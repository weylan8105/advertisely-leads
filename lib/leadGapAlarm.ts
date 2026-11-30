import { prisma } from "./prisma";
import { SHARED_POOL_ACCOUNTS } from "./sharedPool";
import { isEmailConfigured, sendLeadGapEmail } from "./email";

// ─── Missing-leads alarm (owner, Nov 30 2026) ────────────────────────────────
// Nov 29–30: ABCA's new instant forms collected 7 leads at Meta that never
// reached Advertisely (no GHL workflow listed them, and the backup pull's cron
// had been failing for days). Nothing noticed. This compares, per house
// campaign, the leads Meta counted with the leads that actually arrived, and
// emails the admins when a campaign is clearly not delivering, whatever the
// cause (a form missing from GHL, GHL disconnected, a broken funnel, a dead
// cron). Small gaps are normal (repeat submitters, duplicates), so it only
// fires on a real hole.

const TZ = "America/Chicago";
const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v20.0"}`;
const TOKEN = process.env.META_ADS_ACCESS_TOKEN || process.env.META_ADS_MANAGE_TOKEN;

/** Alert when Meta counted at least this many leads and none arrived. */
export const MIN_LEADS_NONE_ARRIVED = 3;
/** ...or when Meta counted at least this many and under half arrived. */
export const MIN_LEADS_PARTIAL = 10;
export const PARTIAL_SHARE = 0.5;
/** Don't repeat an alert for the same campaign inside this window. */
export const REALERT_HOURS = 12;
// Last-alert times live in DistributionCursor (a small id/timestamp table) under
// this prefix, so the alarm needs no schema change.
const CURSOR_PREFIX = "alert:lead-gap:";

export interface CampaignLeadCount {
  account: string;
  campaignId: string;
  campaignName: string;
  metaLeads: number;
}

export interface LeadGap extends CampaignLeadCount {
  arrived: number;
}

/** The campaigns whose leads clearly aren't arriving. */
export function findLeadGaps(meta: CampaignLeadCount[], arrivedByCampaign: Map<string, number>): LeadGap[] {
  return meta
    .map((m) => ({ ...m, arrived: arrivedByCampaign.get(m.campaignId) ?? 0 }))
    .filter(
      (g) =>
        (g.metaLeads >= MIN_LEADS_NONE_ARRIVED && g.arrived === 0) ||
        (g.metaLeads >= MIN_LEADS_PARTIAL && g.arrived < g.metaLeads * PARTIAL_SHARE),
    )
    .sort((a, b) => b.metaLeads - b.arrived - (a.metaLeads - a.arrived));
}

/** Leads Meta counted for a campaign: "lead" covers instant forms and pixel leads. */
export function leadsFromActions(actions: { action_type?: string; value?: string }[] | undefined): number {
  const byType = new Map((actions ?? []).map((a) => [a.action_type ?? "", Number(a.value) || 0]));
  if (byType.has("lead")) return byType.get("lead")!;
  return Math.max(byType.get("onsite_conversion.lead_grouped") ?? 0, byType.get("offsite_conversion.fb_pixel_lead") ?? 0);
}

function ymd(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

async function metaCampaignLeads(since: string, until: string): Promise<{ rows: CampaignLeadCount[]; errors: string[] }> {
  const rows: CampaignLeadCount[] = [];
  const errors: string[] = [];
  if (!TOKEN) return { rows, errors: ["Meta token not configured"] };
  const accounts = Array.from(new Set(Object.values(SHARED_POOL_ACCOUNTS).map((a) => a.account)));
  for (const raw of accounts) {
    const account = raw.startsWith("act_") ? raw : `act_${raw}`;
    const qs = new URLSearchParams({
      level: "campaign",
      fields: "campaign_id,campaign_name,actions",
      time_range: JSON.stringify({ since, until }),
      limit: "500",
      access_token: TOKEN,
    });
    try {
      const res = await fetch(`${GRAPH}/${account}/insights?${qs}`, { cache: "no-store" });
      const json: any = await res.json().catch(() => ({}));
      if (!res.ok || json?.error) throw new Error(json?.error?.message || `HTTP ${res.status}`);
      for (const r of json.data ?? []) {
        const metaLeads = leadsFromActions(r.actions);
        if (metaLeads > 0) rows.push({ account: raw, campaignId: String(r.campaign_id), campaignName: String(r.campaign_name ?? ""), metaLeads });
      }
    } catch (err) {
      errors.push(`${raw}: ${(err as Error).message.slice(0, 200)}`);
    }
  }
  return { rows, errors };
}

async function arrivedByCampaign(since: string): Promise<Map<string, number>> {
  const rows = await prisma!.$queryRaw<{ campaignId: string | null; n: number }[]>`
    SELECT "campaignId", COUNT(*)::int AS n FROM (
      SELECT COALESCE(
        CASE WHEN "utmCampaign" ~ '^[0-9]{10,}$' THEN "utmCampaign" END,
        CASE WHEN "rawFormData"->>'utm_campaign' ~ '^[0-9]{10,}$' THEN "rawFormData"->>'utm_campaign' END,
        substring("rawFormData"::text from 'campaignId[^0-9]{1,12}([0-9]{10,})')
      ) AS "campaignId"
      FROM "Lead"
      -- receivedAt is stored as UTC without a zone: tag it UTC first, then convert.
      WHERE (("receivedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${TZ})::date >= ${since}::date
    ) l GROUP BY 1`;
  return new Map(rows.filter((r) => r.campaignId).map((r) => [r.campaignId!, r.n]));
}

async function adminEmails(): Promise<string[]> {
  const admins = await prisma!.user.findMany({ where: { role: "ADMIN" }, select: { email: true } });
  const fromEnv = (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim());
  return Array.from(
    new Map([...admins.map((u) => u.email), ...fromEnv].filter(Boolean).map((e) => [e!.toLowerCase(), e!])).values(),
  );
}

export interface LeadGapResult {
  since: string;
  until: string;
  checked: number;
  gaps: LeadGap[];
  alerted: string[];
  errors: string[];
}

/**
 * Compare yesterday + today (Central) per house campaign and email the admins
 * about new gaps. `dryRun` reports without emailing or recording anything.
 */
export async function runLeadGapCheck(opts: { dryRun?: boolean } = {}): Promise<LeadGapResult> {
  const until = ymd(new Date());
  const since = ymd(new Date(Date.now() - 86_400_000));
  const [{ rows, errors }, arrived] = await Promise.all([metaCampaignLeads(since, until), arrivedByCampaign(since)]);
  const gaps = findLeadGaps(rows, arrived);
  const result: LeadGapResult = { since, until, checked: rows.length, gaps, alerted: [], errors };
  if (opts.dryRun || gaps.length === 0) return result;

  const cutoff = new Date(Date.now() - REALERT_HOURS * 3_600_000);
  const recent = new Set(
    (
      await prisma!.distributionCursor.findMany({
        where: { id: { in: gaps.map((g) => CURSOR_PREFIX + g.campaignId) }, updatedAt: { gte: cutoff } },
        select: { id: true },
      })
    ).map((c) => c.id),
  );
  const fresh = gaps.filter((g) => !recent.has(CURSOR_PREFIX + g.campaignId));
  if (fresh.length === 0) return result;

  if (isEmailConfigured) {
    for (const toEmail of await adminEmails()) {
      await sendLeadGapEmail({ toEmail, gaps: fresh, since, until }).catch((err) =>
        result.errors.push(`email ${toEmail}: ${(err as Error).message.slice(0, 120)}`),
      );
    }
  }
  for (const g of fresh) {
    const id = CURSOR_PREFIX + g.campaignId;
    await prisma!.distributionCursor.upsert({
      where: { id },
      update: { lastRecipientId: `${g.arrived}/${g.metaLeads}` },
      create: { id, lastRecipientId: `${g.arrived}/${g.metaLeads}` },
    });
    result.alerted.push(g.campaignId);
  }
  return result;
}

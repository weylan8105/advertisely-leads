import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma, isDatabaseConfigured } from "@/lib/prisma";
import { getScorecardSpend } from "@/lib/metaInsights";
import { SPLIT_TESTS, SPLIT_TEST_CAMPAIGN_IDS, scoreSplitTest, type SplitLead, type SplitMove } from "@/lib/splitTest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TZ = "America/Chicago";

function ymdInTz(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/**
 * GET /api/admin/split-test — the open vs filtered split test (lib/splitTest.ts),
 * one row per arm: Meta spend next to what the leads turned into (qualified,
 * contacted, appointments, applications, sales). Admin only.
 */
export async function GET() {
  const session = await getServerSession(authOptions);
  if ((session?.user as any)?.role !== "ADMIN") return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  if (!isDatabaseConfigured || !prisma) return NextResponse.json({ error: "Database not configured" }, { status: 503 });

  const since = SPLIT_TESTS.reduce((m, t) => (t.since < m ? t.since : m), SPLIT_TESTS[0].since);
  const until = ymdInTz(new Date());

  // Each test counts spend over its own dates (a test ended early stops at its until day).
  const lastDay = (t: (typeof SPLIT_TESTS)[number]) => (t.until && t.until < until ? t.until : until);
  // A test that hasn't started yet has no range to ask Meta for (since would be after until).
  const ranges = [...new Set(SPLIT_TESTS.filter((t) => t.since <= lastDay(t)).map((t) => `${t.since}|${lastDay(t)}`))];

  const [spends, leads] = await Promise.all([
    Promise.all(ranges.map((r) => getScorecardSpend(r.split("|")[0], r.split("|")[1]))),
    prisma.$queryRaw<SplitLead[]>`
      SELECT * FROM (
        SELECT id, "rawFormData",
               to_char((("receivedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${TZ})::date, 'YYYY-MM-DD') AS "receivedDay", "pipelineStage", "soldAt", "soldPremiumCents",
               ("trashedAt" IS NOT NULL) AS trashed,
               COALESCE(
                 CASE WHEN "utmCampaign" ~ '^[0-9]{10,}$' THEN "utmCampaign" END,
                 CASE WHEN "rawFormData"->>'utm_campaign' ~ '^[0-9]{10,}$' THEN "rawFormData"->>'utm_campaign' END,
                 substring("rawFormData"::text from 'campaignId[^0-9]{1,12}([0-9]{10,})')
               ) AS "campaignId"
        FROM "Lead"
        -- receivedAt is stored as UTC without a zone: tag it UTC first, then convert.
        WHERE (("receivedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${TZ})::date >= ${since}::date
      ) l
      WHERE l."campaignId" = ANY(${SPLIT_TEST_CAMPAIGN_IDS})`,
  ]);

  const moves: SplitMove[] = leads.length
    ? await prisma.leadActivity.findMany({
        where: { leadId: { in: leads.map((l) => l.id) }, type: "STATUS_CHANGED" },
        select: { leadId: true, body: true, metadata: true },
      })
    : [];

  const spendByRange = new Map<string, Map<string, number>>();
  ranges.forEach((r, i) => {
    const byCampaign = new Map<string, number>();
    for (const ad of spends[i].ads) {
      if (!ad.campaignId) continue;
      byCampaign.set(ad.campaignId, (byCampaign.get(ad.campaignId) ?? 0) + ad.spendCents);
    }
    spendByRange.set(r, byCampaign);
  });

  return NextResponse.json({
    configured: spends.every((s) => s.configured),
    errors: [...new Set(spends.flatMap((s) => s.errors))],
    until,
    tests: SPLIT_TESTS.map((t) => ({
      key: t.key,
      label: t.label,
      account: t.account,
      since: t.since,
      studyEnds: t.studyEnds,
      until: t.until ?? null,
      arms: scoreSplitTest(t, leads, moves, spendByRange.get(`${t.since}|${lastDay(t)}`) ?? new Map()),
    })),
  });
}

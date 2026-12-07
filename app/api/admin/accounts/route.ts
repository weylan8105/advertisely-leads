import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma, isDatabaseConfigured } from "@/lib/prisma";
import { deliveredCounts } from "@/lib/orderProgress";
import { weeklyLeadAllotment, endDueSubscriptions } from "@/lib/leadSubscription";
import { PIPELINE_STAGES } from "@/data/pipeline";
import { compareAccounts } from "@/lib/adminAccountSort";
import { enabledLeadTypes } from "@/lib/leadTypes";
import { ORDERS_MOVED_TO_AD_SPEND, movedToAdSpend } from "@/lib/advertiserProgram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/accounts
 * Admin-only. One row per client account with pipeline breakdown + conversion,
 * so an admin can see who's converting and who isn't.
 */
export async function GET() {
  if (!isDatabaseConfigured || !prisma) {
    return NextResponse.json({ error: "Database not configured" }, { status: 503 });
  }
  const session = await getServerSession(authOptions);
  if (!session?.user || (session.user as any).role !== "ADMIN") {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 });
  }

  const [leadGroups, soldLeads, orderAgg, latestOrders, users, ringyIntegrations] = await Promise.all([
    prisma.lead.groupBy({
      by: ["assignedUserId", "pipelineStage"],
      where: { assignedUserId: { not: null } },
      _count: { _all: true },
    }),
    prisma.lead.findMany({
      where: { assignedUserId: { not: null }, pipelineStage: "issued-paid" },
      select: { assignedUserId: true, soldPremiumCents: true },
    }),
    // Total spend + most-recent order date (aggregated across all their orders).
    // An order moved to ad spend is counted there, not as lead spend too.
    prisma.order.groupBy({
      by: ["userId"],
      where: { id: { notIn: Object.keys(ORDERS_MOVED_TO_AD_SPEND) } },
      _sum: { totalCents: true, bucksAppliedCents: true },
      _max: { createdAt: true },
    }),
    // Every order — the progress bar sums the COMBINED total across all of a
    // client's orders (a client can place several at once, e.g. a 50 + a 25).
    prisma.order.findMany({
      orderBy: { createdAt: "desc" },
      select: { id: true, userId: true, quantity: true, status: true },
    }),
    prisma.user.findMany({ select: { id: true, name: true, email: true, role: true, agency: true, phone: true, isAdvertiser: true, leadTypes: true, createdAt: true } }),
    // Ringy lead-forwarding, so advertiser rows can show connected/not.
    prisma.integration.findMany({ where: { type: "RINGY", enabled: true }, select: { userId: true } }),
  ]);
  const ringyConnectedIds = new Set(ringyIntegrations.map((r) => r.userId));

  const byUser: Record<string, { delivered: number; byStage: Record<string, number> }> = {};
  for (const g of leadGroups) {
    const u = g.assignedUserId as string;
    (byUser[u] ??= { delivered: 0, byStage: {} });
    byUser[u].byStage[g.pipelineStage] = g._count._all;
    byUser[u].delivered += g._count._all;
  }
  const soldByUser: Record<string, number> = {};
  const apByUser: Record<string, number> = {};
  for (const s of soldLeads) {
    const u = s.assignedUserId as string;
    soldByUser[u] = (soldByUser[u] ?? 0) + 1;
    apByUser[u] = (apByUser[u] ?? 0) + (s.soldPremiumCents ?? 0);
  }
  const spendByUser: Record<string, number> = {};
  const lastOrderByUser: Record<string, Date | null> = {};
  for (const o of orderAgg) {
    // Cash only — anything paid with Advertisely Bucks isn't revenue.
    spendByUser[o.userId] = Math.max(0, (o._sum.totalCents ?? 0) - (o._sum.bucksAppliedCents ?? 0));
    lastOrderByUser[o.userId] = o._max.createdAt ?? null;
  }
  // ALL orders per user — progress is the COMBINED total across every order a
  // client has placed (e.g. a 50 + a 25 shows as one 75-lead bar), not just the
  // latest. (Luke places two at once; both must be visible.)
  const ordersByUser: Record<string, { id: string; quantity: number }[]> = {};
  for (const o of latestOrders) {
    // A refunded order is closed, however many leads it delivered.
    if (o.status === "REFUNDED") continue;
    // An order moved to ad spend owes no leads: without this it reads as an
    // open "0/50" and hides the advertiser's ad spend bar.
    if (movedToAdSpend(o.id)) continue;
    (ordersByUser[o.userId] ??= []).push({ id: o.id, quantity: o.quantity });
  }
  // LIVE delivered count per order (non-trashed leads) so the bar reflects
  // reality and never drifts from the stored counter.
  const liveByOrder = await deliveredCounts(latestOrders.map((o) => o.id));
  const userMap = Object.fromEntries(users.map((u) => [u.id, u]));

  // Active lead subscriptions → a single "Subscription" progress bar driven by
  // the subscriber's weekly Order(s), so it reflects exactly what they paid for
  // and can NEVER read over their paid amount (orders cap delivery at quantity).
  // We sum the subscription orders from the current cycle (created in the last
  // 8 days); if none exist yet, we fall back to the weekly allotment as the
  // denominator so a brand-new subscriber still shows a 0/allotment bar.
  const SUB_ORDER_WINDOW_MS = 8 * 86_400_000;
  // A subscription that has paid its minimum stops renewing. The webhook sets
  // that as the last payment lands; this catches any it missed.
  await endDueSubscriptions();
  const activeSubs = await prisma.leadSubscription.findMany({
    where: { status: { not: "canceled" } },
    select: { userId: true, status: true, weeklyCents: true },
  });
  const subUserIds = activeSubs.map((s) => s.userId);
  const recentSubOrders = subUserIds.length
    ? await prisma.order.findMany({
        where: {
          userId: { in: subUserIds },
          stripeInvoiceId: { not: null },
          status: { notIn: ["REFUNDED"] },
          createdAt: { gte: new Date(Date.now() - SUB_ORDER_WINDOW_MS) },
        },
        select: { id: true, userId: true, quantity: true },
      })
    : [];
  const subOrderLive = await deliveredCounts(recentSubOrders.map((o) => o.id));
  const subOrdersByUser: Record<string, { ordered: number; delivered: number }> = {};
  for (const o of recentSubOrders) {
    const agg = (subOrdersByUser[o.userId] ??= { ordered: 0, delivered: 0 });
    agg.ordered += o.quantity;
    agg.delivered += Math.min(subOrderLive[o.id] ?? 0, o.quantity);
  }
  const subByUser: Record<
    string,
    { status: string; weeklyCents: number; leadsPerWeek: number; deliveredThisWeek: number; progressPct: number }
  > = {};
  for (const s of activeSubs) {
    const agg = subOrdersByUser[s.userId];
    const ordered = agg?.ordered || weeklyLeadAllotment(s.weeklyCents);
    const delivered = agg?.delivered || 0;
    subByUser[s.userId] = {
      status: s.status,
      weeklyCents: s.weeklyCents,
      leadsPerWeek: ordered,
      deliveredThisWeek: delivered,
      progressPct: ordered > 0 ? Math.min(100, Math.round((delivered / ordered) * 100)) : 0,
    };
  }

  // Every non-admin account appears from signup, whether or not they've bought
  // anything, so advertisers and their shared clients are visible right away.
  const clientIds = users.filter((u) => u.isAdvertiser || u.role !== "ADMIN").map((u) => u.id);
  const ids = new Set<string>([
    ...Object.keys(byUser),
    ...Object.keys(spendByUser),
    ...Object.keys(subByUser),
    ...clientIds,
  ]);
  const accounts = [...ids]
    .map((id) => {
      const u = (userMap[id] ?? {}) as any;
      const d = byUser[id] ?? { delivered: 0, byStage: {} };
      const sold = soldByUser[id] ?? 0;
      return {
        userId: id,
        name: u.name ?? null,
        email: u.email ?? null,
        phone: u.phone ?? null,
        role: u.role ?? "AGENT",
        agency: u.agency ?? null,
        delivered: d.delivered,
        byStage: d.byStage,
        sold,
        apCents: apByUser[id] ?? 0,
        leadSpendCents: spendByUser[id] ?? 0,
        lastOrderAt: lastOrderByUser[id] ?? null,
        hasOrder: !!lastOrderByUser[id],
        joinedAt: u.createdAt ?? null,
        subscription: subByUser[id] ?? null,
        isAdvertiser: u.isAdvertiser ?? false,
        ringyConnected: ringyConnectedIds.has(id),
        // Lead types switched on (dashboard "Lead types"); admins can flip them here too.
        leadTypes: enabledLeadTypes(u.leadTypes),
        conversionPct: d.delivered > 0 ? Math.round((sold / d.delivered) * 100) : 0,
        // Progress = combined total across this client's INCOMPLETE orders only
        // (still being fulfilled), from a LIVE lead count. Fully delivered orders
        // are excluded, so the bar shows outstanding work — not lifetime history.
        // Each order is capped at its own quantity so overflow can't inflate it.
        orderedQty: (ordersByUser[id] ?? [])
          .filter((o) => (liveByOrder[o.id] ?? 0) < o.quantity)
          .reduce((s, o) => s + o.quantity, 0),
        fulfilledQty: (ordersByUser[id] ?? [])
          .filter((o) => (liveByOrder[o.id] ?? 0) < o.quantity)
          .reduce((s, o) => s + Math.min(liveByOrder[o.id] ?? 0, o.quantity), 0),
        orderProgressPct: (() => {
          const open = (ordersByUser[id] ?? []).filter((o) => (liveByOrder[o.id] ?? 0) < o.quantity);
          const ordered = open.reduce((s, o) => s + o.quantity, 0);
          if (ordered <= 0) return 0;
          const done = open.reduce((s, o) => s + Math.min(liveByOrder[o.id] ?? 0, o.quantity), 0);
          return Math.min(100, Math.round((done / ordered) * 100));
        })(),
      };
    })
    // Admins only show here once they've taken leads or bought something.
    .filter((a) => a.email && (a.role !== "ADMIN" || a.delivered > 0 || a.leadSpendCents > 0 || a.orderedQty > 0 || a.subscription || a.isAdvertiser))
    .sort(compareAccounts);

  return NextResponse.json({
    accounts,
    stages: PIPELINE_STAGES.map((s) => ({ id: s.id, label: s.label })),
  });
}

import { describe, it, expect, vi } from "vitest";

/** SHARED_POOL (lib/sharedPool.ts). Pure rules + delivery/charge with mocked deps; never touches a real DB. */

const payments: any[] = [];
const delivered: any[] = [];
const advertisers: any[] = [];
const summaries = new Map<string, any>();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    adSpendPayment: { create: vi.fn(async ({ data }: any) => { payments.push(data); return data; }) },
    user: { findMany: vi.fn(async () => advertisers) },
  },
  isDatabaseConfigured: true,
}));
vi.mock("@/lib/house", () => ({
  deliverLeadToOwner: vi.fn(async (...args: any[]) => { delivered.push(args); return args[0] !== "TAKEN"; }),
}));
vi.mock("@/lib/adSpend", () => ({
  SHARED_LEAD_METHOD: "shared-lead",
  getAdSpendSummary: vi.fn(async (id: string) => summaries.get(id) ?? null),
  forgetAdSpendSummary: vi.fn(),
}));

const { sharedPoolOf, cplFromInsights, combineInsights, licensedIn, deliverSharedLeadToClient, sharedClientSlots, TOGGLE_ONLY_POOLS, recentCplCents, pricingWindowStart, withoutClientStamp, MIN_SHARED_CPL_CENTS, poolSpendRow, isBuyerOnlyLead, BUYER_ONLY } =
  await import("@/lib/sharedPool");
const { leadTypeOn, enabledLeadTypes, storedLeadTypes } = await import("@/lib/leadTypes");

describe("shared lead pool", () => {
  it("takes ABCA quiz leads and Enhanced Wealth Blue Collar page leads only", () => {
    expect(sharedPoolOf({ source: "early-retirement-quiz", rawFormData: {} })).toBe("abca");
    // ABCA instant form (Nov 29 2026): same pool as the quiz, but never a client's stamped copy.
    expect(sharedPoolOf({ source: "Meta - ABCA - Instant Form 11/29 v1", rawFormData: { form_id: "1685933226880246", campaignId: "1" }, packageId: "blue-collar-iul" })).toBe("abca");
    expect(sharedPoolOf({ source: "Meta - ABCA - Instant Form 11/29 v1", rawFormData: { form_id: "1685933226880246", advertiser_name: "Jace Jensen" }, packageId: "blue-collar-iul" })).toBeNull();
    expect(sharedPoolOf({ source: "Meta - ABCA - Instant Form 11/29 FILTERED v1", rawFormData: { form_id: "2360628501423724", campaignId: "120251118295040207" }, packageId: "blue-collar-iul" })).toBe("abca");
    // Through GHL (Nov 30 2026): the form id sits inside the contact's attribution, a JSON string.
    const ghlContact = JSON.stringify({ lastAttributionSource: { formId: "1685933226880246", campaignId: "120251184285470207" } });
    expect(sharedPoolOf({ source: "facebook", rawFormData: { contact: ghlContact }, packageId: "blue-collar-iul" })).toBe("abca");
    const ewContact = JSON.stringify({ lastAttributionSource: { formId: "1176358311622999", campaignId: "120251958292870396" } });
    expect(sharedPoolOf({ source: "facebook", rawFormData: { contact: ewContact }, packageId: "blue-collar-iul" })).not.toBe("abca");
    // A new house ABCA form that linked itself, before its id is listed.
    expect(sharedPoolOf({ source: "Meta - ABCA - Instant Form 12/10 v2", rawFormData: { form_id: "999999999999", campaignId: "1" }, packageId: "blue-collar-iul" })).toBe("abca");
    expect(sharedPoolOf({ source: "Meta - EW - Blue Collar Lead Form 12/03", rawFormData: { form_id: "5225627467663585" }, packageId: "blue-collar-iul" })).toBe("ew");
    expect(sharedPoolOf({ source: "facebook", rawFormData: {}, campaignName: "Blue Collar ER - Updated Messaging OTP", packageId: "blue-collar-iul" })).toBe("ew");
    // A client's own campaign leads stay out.
    expect(sharedPoolOf({ source: "facebook", rawFormData: { advertiser_name: "Jace Jensen" }, campaignName: "Advertisely Advertiser - Jace Jensen", packageId: "blue-collar-iul" })).toBeNull();
  });

  it("cost per lead = spend / leads from Meta insights", () => {
    expect(cplFromInsights({ spend: "4712.56", actions: [{ action_type: "lead", value: "146" }] })).toBe(3228);
    expect(cplFromInsights({ spend: "3129.50", actions: [{ action_type: "offsite_conversion.fb_pixel_lead", value: "153" }] })).toBe(2045);
    expect(cplFromInsights({ spend: "10", actions: [] })).toBeNull();
    expect(cplFromInsights(undefined)).toBeNull();
  });

  it("licensing: none on file means everywhere", () => {
    expect(licensedIn([], "TX")).toBe(true);
    expect(licensedIn(["TX"], "TX")).toBe(true);
    expect(licensedIn(["TX"], "CA")).toBe(false);
  });

  it("delivers like the client's own campaign and charges their balance once", async () => {
    const ok = await deliverSharedLeadToClient("L1", { userId: "JACE", name: "Jace", cplCents: 2045 }, "abca");
    expect(ok).toBe(true);
    expect(delivered[0][1]).toBe("JACE");
    expect(delivered[0][3]).toEqual({ skipTeamFunding: true });
    expect(payments).toEqual([expect.objectContaining({ userId: "JACE", amountCents: -2045, method: "shared-lead" })]);
  });

  it("a free slot delivers the lead without charging", async () => {
    payments.length = 0;
    expect(await deliverSharedLeadToClient("L2", { userId: "DAVID", name: "David", cplCents: 0, free: true }, "ew")).toBe(true);
    expect(payments).toEqual([]);
  });

  it("charges nothing when the lead was already taken", async () => {
    payments.length = 0;
    expect(await deliverSharedLeadToClient("TAKEN", { userId: "JACE", name: "Jace", cplCents: 2045 }, "abca")).toBe(false);
    expect(payments).toEqual([]);
  });

  it("puts nurse leads (EWWS Nurses form, HWA quiz) in their own opt-in pool", () => {
    expect(sharedPoolOf({ source: "facebook", rawFormData: {}, campaignName: "EWWS - Nurses - Instant Form - Closed Deals", packageId: "healthcare-iul" })).toBe("nurse");
    expect(sharedPoolOf({ source: "healthcare-wealth-quiz", rawFormData: {}, packageId: "healthcare-iul" })).toBe("nurse");
    // Already delivered to someone, or a client's own nurse campaign: not ours to share.
    expect(sharedPoolOf({ source: "facebook", rawFormData: { advertiser_name: "Ryan" }, packageId: "healthcare-iul" })).toBeNull();
    expect(sharedPoolOf({ source: "facebook", rawFormData: {}, campaignName: "Advertisely Advertiser - Jace Jensen", packageId: "healthcare-iul" })).toBeNull();
  });

  it("adds up several campaigns' insights for one pool's cost per lead", () => {
    const row = combineInsights([
      { spend: "100.00", actions: [{ action_type: "lead", value: "5" }] },
      undefined,
      { spend: "50.00", actions: [{ action_type: "lead", value: "5" }] },
    ]);
    expect(cplFromInsights(row)).toBe(1500);
    expect(combineInsights([undefined])).toBeUndefined();
  });

  // Shapes copied from real prod leads (Nov 2026), names and contact details left out.
  const EWWS_NURSE = { source: "facebook", rawFormData: { campaignId: "120249692494360601" }, campaignName: "EWWS - Nurses - Instant Form - Closed Deals", packageId: "healthcare-iul" };
  const EWWS_NURSE_NO_NAME = { source: "Facebook instant form", rawFormData: { meta: { campaignId: "120249692494360601" } }, campaignName: "", packageId: "healthcare-iul" };
  const EWWS_BC = { source: "facebook", rawFormData: { campaignId: "120249692494140601" }, campaignName: "EWWS - Blue Collar - Instant Form - Closed Deals", packageId: "blue-collar-iul" };
  const EWWS_BC_NO_NAME = { source: "facebook", rawFormData: { campaignId: "120249710458680601" }, campaignName: null, packageId: "blue-collar-iul" };
  const EW_BC = { source: "facebook", rawFormData: {}, campaignName: "Blue Collar ER - Updated Messaging OTP", packageId: "blue-collar-iul" };

  it("sorts Essential Workers leads by campaign: Nurses → nurse, Blue Collar → ewws", () => {
    expect(sharedPoolOf(EWWS_NURSE)).toBe("nurse");
    expect(sharedPoolOf(EWWS_NURSE_NO_NAME)).toBe("nurse");
    expect(sharedPoolOf(EWWS_BC)).toBe("ewws");
    expect(sharedPoolOf(EWWS_BC_NO_NAME)).toBe("ewws");
    // The Nurses campaign wins even if a lead was mislabeled Blue Collar.
    expect(sharedPoolOf({ ...EWWS_NURSE, packageId: "blue-collar-iul" })).toBe("nurse");
    // Enhanced Wealth Blue Collar is unchanged.
    expect(sharedPoolOf(EW_BC)).toBe("ew");
    expect(TOGGLE_ONLY_POOLS.has("ewws") && TOGGLE_ONLY_POOLS.has("nurse")).toBe(true);
    expect(TOGGLE_ONLY_POOLS.has("ew") || TOGGLE_ONLY_POOLS.has("abca")).toBe(false);
  });

  it("stores the switches: Blue Collar on by default, Nurse off by default", () => {
    expect(enabledLeadTypes([])).toEqual(["blue-collar-iul"]);
    expect(storedLeadTypes(["blue-collar-iul", "healthcare-iul"])).toEqual(["healthcare-iul"]);
    expect(storedLeadTypes(["healthcare-iul"])).toEqual(["-blue-collar-iul", "healthcare-iul"]);
    expect(storedLeadTypes([])).toEqual(["-blue-collar-iul"]);
    expect(storedLeadTypes(["junk"])).toEqual(["-blue-collar-iul"]);
    expect(leadTypeOn(["-blue-collar-iul", "healthcare-iul"], "blue-collar-iul")).toBe(false);
    expect(leadTypeOn(["-blue-collar-iul", "healthcare-iul"], "healthcare-iul")).toBe(true);
  });

  it("only offers each lead to advertisers with that lead type on", async () => {
    const summary = { errors: [], program: { mustJoin: false, member: false }, balanceCents: 100_000, costPerLeadCents: 3000, spendCents: 0, leads: 0 };
    advertisers.length = 0;
    advertisers.push(
      { id: "bc-only", name: "Blue Collar only", email: "a@x.test", licensedStates: ["TX"], leadTypes: [], ownedOrganizations: [] },
      { id: "both", name: "Both", email: "b@x.test", licensedStates: ["TX"], leadTypes: ["healthcare-iul"], ownedOrganizations: [] },
      { id: "nurse-only", name: "Nurse only", email: "c@x.test", licensedStates: ["TX"], leadTypes: ["-blue-collar-iul", "healthcare-iul"], ownedOrganizations: [] },
      { id: "nothing", name: "Nothing", email: "d@x.test", licensedStates: ["TX"], leadTypes: ["-blue-collar-iul"], ownedOrganizations: [] },
      { id: "wrong-state", name: "Florida", email: "e@x.test", licensedStates: ["FL"], leadTypes: ["healthcare-iul"], ownedOrganizations: [] },
      // The upline's states decide: a teammate licensed in TX doesn't bring TX leads to a FL-only upline.
      { id: "fl-upline", name: "FL upline", email: "g@x.test", licensedStates: ["FL"], leadTypes: ["healthcare-iul"], ownedOrganizations: [{ memberships: [{ user: { licensedStates: ["TX"] } }] }] },
      { id: "broke", name: "No budget", email: "f@x.test", licensedStates: ["TX"], leadTypes: ["healthcare-iul"], ownedOrganizations: [] },
    );
    for (const a of advertisers) summaries.set(a.id, { ...summary, ...(a.id === "broke" ? { balanceCents: 0 } : {}) });

    const ids = async (pool: any) => (await sharedClientSlots("TX", pool)).map((c) => c.userId);
    expect(await ids("nurse")).toEqual(["both", "nurse-only"]);
    expect(await ids("ewws")).toEqual(["bc-only", "both"]);
    expect(await ids("ew")).toEqual(["bc-only", "both"]);
  });
});

describe("price per lead: last 72 hours, $20 minimum", () => {
  const row = (spend: string, leads: number) => ({ spend, actions: [{ action_type: "lead", value: String(leads) }] });
  it("uses the last 3 days plus today, added together", () => {
    // $900 + $300 over 30 + 10 leads = $30.00
    expect(recentCplCents([row("900.00", 30), row("300.00", 10)], undefined, 9999)).toBe(3000);
    // The week's figure is ignored when the last 72 hours has leads.
    expect(recentCplCents([row("900.00", 30), undefined], row("7000.00", 100), 9999)).toBe(3000);
  });
  it("never charges less than $20", () => {
    expect(MIN_SHARED_CPL_CENTS).toBe(2000);
    expect(recentCplCents([row("174.50", 10)], undefined, 9999)).toBe(2000); // $17.45 → $20
    expect(recentCplCents([], undefined, 1759)).toBe(2000); // fallback below the minimum
  });
  it("never divides the spend by more leads than actually arrived", () => {
    // Meta counted 45 leads for $1,461.19 but only 37 reached the CRM: $39.49, not $32.47.
    expect(recentCplCents([row("1461.19", 45)], undefined, 9999, 37)).toBe(3949);
    // More arrived than Meta counted (late attribution): keep Meta's count.
    expect(recentCplCents([row("300.00", 10)], undefined, 9999, 12)).toBe(3000);
    // Arrived count unknown or zero: Meta's count.
    expect(recentCplCents([row("300.00", 10)], undefined, 9999, null)).toBe(3000);
    expect(recentCplCents([row("300.00", 10)], undefined, 9999, 0)).toBe(3000);
    // Far fewer than Meta counted means our count is off, not the price: Meta's count.
    expect(recentCplCents([row("300.00", 10)], undefined, 9999, 4)).toBe(3000);
  });
  it("counts a delivered lead in the pool it arrived in, despite the client's name on it", () => {
    const lead = { source: "Meta - Blue Collar", rawFormData: { advertiser_name: "Jace Jensen", form_id: "1" }, campaignName: "Blue Collar ER - Updated Messaging OTP", packageId: "blue-collar-iul" };
    expect(sharedPoolOf(lead)).toBe(null);
    expect(sharedPoolOf({ ...lead, rawFormData: withoutClientStamp(lead.rawFormData) })).toBe("ew");
  });
  it("starts the pricing window at midnight Central, three days back", () => {
    expect(pricingWindowStart(new Date("2026-11-17T17:00:00Z")).toISOString()).toBe("2026-11-14T06:00:00.000Z");
    // Before midnight Central the UTC date is already a day ahead.
    expect(pricingWindowStart(new Date("2026-11-18T03:00:00Z")).toISOString()).toBe("2026-11-14T06:00:00.000Z");
    // Daylight time (UTC-5).
    expect(pricingWindowStart(new Date("2026-07-10T17:00:00Z")).toISOString()).toBe("2026-07-07T05:00:00.000Z");
  });
  it("falls back to the last 7 days, then the fixed figure, when the 72 hours has no leads", () => {
    expect(recentCplCents([{ spend: "50.00", actions: [] }, undefined], row("640.00", 20), 9999)).toBe(3200);
    expect(recentCplCents([undefined, undefined], undefined, 3228)).toBe(3228);
  });

  describe("every house campaign counts toward the price", () => {
    const camp = (campaign_id: string, campaign_name: string, spend: string, leads = 0) => ({
      campaign_id, campaign_name, spend, actions: leads ? [{ action_type: "lead", value: String(leads) }] : [],
    });
    it("adds test campaigns and campaigns with no leads, leaves clients' own campaigns out", () => {
      const rows = [
        camp("1", "Advertisely ABCA / Lead Purchase / Team Use", "3783.42", 161),
        camp("2", "Advertisely ABCA / Lead Purchase / Text message Test", "225.04"),
        camp("3", "Advertisely Advertiser - Jace Jensen", "249.59", 4),
        camp("4", "Custom client campaign", "500.00", 10),
      ];
      const row = poolSpendRow("abca", rows, new Set(["4"]));
      expect(row?.spend).toBe("4008.46");
      // $4,008.46 over the 159 leads that arrived = $25.21, vs $23.80 from the main campaign alone.
      expect(recentCplCents([row], undefined, 9999, 159)).toBe(2521);
    });
    it("splits the Essential Workers account into nurse and Blue Collar", () => {
      const rows = [
        camp("120249692494360601", "EWWS - Nurses - Instant Form - Closed Deals", "319.45", 20),
        camp("9", "EWWS - Blue Collar - Instant Form - Closed Deals", "151.04", 2),
        camp("8", "EWWS - Retargeting test", "40.00"),
      ];
      expect(poolSpendRow("nurse", rows)?.spend).toBe("319.45");
      expect(poolSpendRow("ewws", rows)?.spend).toBe("191.04");
    });
    it("an account with no house spend prices from nothing (falls back), not from clients' campaigns", () => {
      const row = poolSpendRow("abca", [camp("3", "Advertisely Advertiser - David Layton", "67.69", 1)]);
      expect(cplFromInsights(row)).toBeNull();
      expect(poolSpendRow("abca", [])).toBeUndefined();
    });
  });

  describe("buyers-only ABCA campaign (owner, Nov 29 2026)", () => {
    const quiz = (raw: Record<string, unknown>) => ({ source: "early-retirement-quiz", rawFormData: raw });
    it("tells the old campaign's leads apart by the /start page or the campaign id", () => {
      expect(isBuyerOnlyLead(quiz({ quiz_variant: "buyers" }))).toBe(true);
      expect(isBuyerOnlyLead(quiz({ utm_campaign: BUYER_ONLY.campaignIds[0] }))).toBe(true);
      expect(isBuyerOnlyLead(quiz({ quiz_variant: "open", utm_campaign: "120251118033170207" }))).toBe(false);
      expect(isBuyerOnlyLead(quiz({}))).toBe(false);
      // Only the ABCA quiz funnel.
      expect(isBuyerOnlyLead({ source: "facebook", rawFormData: { quiz_variant: "buyers" } })).toBe(false);
    });
    it("keeps them out of every shared pool, so no advertiser can get one", () => {
      expect(sharedPoolOf(quiz({ quiz_variant: "buyers" }))).toBeNull();
      expect(sharedPoolOf(quiz({ utm_campaign: BUYER_ONLY.campaignIds[0] }))).toBeNull();
      // The split test's leads stay in the ABCA pool.
      expect(sharedPoolOf(quiz({ quiz_variant: "open" }))).toBe("abca");
      expect(sharedPoolOf(quiz({}))).toBe("abca");
    });
    it("leaves its spend out of the ABCA price advertisers pay", () => {
      const rows = [
        { campaign_id: BUYER_ONLY.campaignIds[0], campaign_name: "Advertisely ABCA / Lead Purchase / Team Use", spend: "500", actions: [{ action_type: "lead", value: "10" }] },
        { campaign_id: "120251118033170207", campaign_name: "11/24/26 - SPLIT TEST: OPEN", spend: "100", actions: [{ action_type: "lead", value: "2" }] },
      ];
      expect(poolSpendRow("abca", rows as any)?.spend).toBe("100");
    });
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * BUYER_ONLY (lib/sharedPool.ts, owner Nov 29 2026): leads from the old ABCA campaign
 * (/start page) go only to buyers with an open order, never to an advertiser client,
 * rotation guest (Kyle), admin overflow (Ryan), replacement or the house.
 * Mocked prisma and routing deps with SYNTHETIC data; never touches a real DB.
 */

let leadRow: any;
const prismaMock = {
  lead: {
    findUnique: vi.fn(async () => leadRow),
    updateMany: vi.fn(async () => ({ count: 1 })),
  },
  order: { findMany: vi.fn(async () => []) },
  user: { findMany: vi.fn(async () => []) },
  leadActivity: { create: vi.fn() },
  distributionCursor: { findUnique: vi.fn(async () => null), upsert: vi.fn() },
};
vi.mock("@/lib/prisma", () => ({ isDatabaseConfigured: true, get prisma() { return prismaMock; } }));
vi.mock("./prisma", () => ({ isDatabaseConfigured: true, get prisma() { return prismaMock; } }));
vi.mock("@/lib/goldmineAlert", () => ({ alertGoldmineTeamOfNewLead: vi.fn() }));
vi.mock("./goldmineAlert", () => ({ alertGoldmineTeamOfNewLead: vi.fn() }));

const assignOverflowLeadTo = vi.fn(async () => true);
vi.mock("@/lib/house", () => ({
  getHouseAccount: vi.fn(async () => ({ userId: "RYAN", organizationId: "org" })),
  getEligibleAdminSlots: vi.fn(async () => [{ userId: "RYAN", organizationId: "org", licensedStates: [], leadTypes: null }]),
  assignOverflowLeadTo,
}));
const tryReplacementForFreshLead = vi.fn(async () => "REPLACED");
vi.mock("@/lib/replacement", () => ({ tryReplacementForFreshLead }));
vi.mock("@/lib/leadCostLedger", () => ({ adminLeadFunded: vi.fn(async () => true) }));
vi.mock("@/lib/housePause", () => ({ isHousePaused: () => false }));
vi.mock("@/lib/clientPause", () => ({ isClientPaused: () => false }));
vi.mock("@/lib/fewestFirst", () => ({ FEWEST_FIRST: { enabled: false }, fewestFirstOrder: (o: string[]) => o, leadsReceivedRecently: vi.fn(async () => new Map()) }));

const assignLeadToGuest = vi.fn(async () => true);
const routeEwTextVerifiedToGuest = vi.fn(async () => true);
vi.mock("@/lib/tempRotationGuest", async (orig) => ({
  ...(await orig<any>()),
  TEMP_ROTATION_GUEST: { enabled: true },
  getRotationGuests: vi.fn(async () => [{ userId: "KYLE", licensedStates: [] }]),
  guestLicensedFor: () => true,
  assignLeadToGuest,
  routeEwTextVerifiedToGuest,
}));

const deliverSharedLeadToClient = vi.fn(async () => true);
vi.mock("@/lib/sharedPool", async (orig) => ({
  ...(await orig<any>()),
  sharedClientSlots: vi.fn(async () => [{ userId: "JACE" }]),
  deliverSharedLeadToClient,
}));

const { tryFulfillForNewLead } = await import("@/lib/fulfillment");

const quizLead = (raw: Record<string, unknown>) => ({
  id: "L1",
  assignedUserId: null,
  source: "early-retirement-quiz",
  state: "TX",
  packageId: "blue-collar-iul",
  tags: [],
  receivedAt: new Date(),
  rawFormData: { source: "early-retirement-quiz", ...raw },
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("buyers-only ABCA campaign routing", () => {
  it("never hands a /start lead to an advertiser, guest, admin overflow, replacement or the house", async () => {
    leadRow = quizLead({ quiz_variant: "buyers" });
    await tryFulfillForNewLead("L1");
    expect(tryReplacementForFreshLead).not.toHaveBeenCalled();
    expect(routeEwTextVerifiedToGuest).not.toHaveBeenCalled();
    expect(deliverSharedLeadToClient).not.toHaveBeenCalled();
    expect(assignLeadToGuest).not.toHaveBeenCalled();
    expect(assignOverflowLeadTo).not.toHaveBeenCalled();
    // No buyer had an open order: it stays in the bank, unassigned.
    expect(prismaMock.lead.updateMany).not.toHaveBeenCalled();
  });

  it("still rotates a split-test lead to advertisers as before", async () => {
    routeEwTextVerifiedToGuest.mockResolvedValueOnce(false);
    leadRow = quizLead({ quiz_variant: "open" });
    await tryFulfillForNewLead("L1");
    expect(tryReplacementForFreshLead).toHaveBeenCalled(); // replacements keep first claim
  });

  it("offers a split-test lead to clients, guests and admins once replacements pass", async () => {
    routeEwTextVerifiedToGuest.mockResolvedValueOnce(false);
    tryReplacementForFreshLead.mockResolvedValueOnce(null as any);
    leadRow = quizLead({ quiz_variant: "open" });
    await tryFulfillForNewLead("L1");
    const offered = assignOverflowLeadTo.mock.calls.length + assignLeadToGuest.mock.calls.length + deliverSharedLeadToClient.mock.calls.length;
    expect(offered).toBe(1);
  });
});

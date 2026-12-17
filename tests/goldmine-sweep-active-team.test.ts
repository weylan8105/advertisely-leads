import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Goldmine sweep: a team is skipped while its owner works in a different team.
 * Their Goldmine tab shows the team they work in, so leads moved into their own
 * (personal) team's Goldmine would vanish from every screen they have. Mocked
 * prisma with SYNTHETIC data.
 */

const prismaMock = {
  organization: { findMany: vi.fn(), findUnique: vi.fn() },
  lead: { findMany: vi.fn(), updateMany: vi.fn() },
  leadActivity: { createMany: vi.fn() },
};
vi.mock("@/lib/prisma", () => ({
  isDatabaseConfigured: true,
  get prisma() { return prismaMock; },
}));
const getOrgContext = vi.fn();
vi.mock("@/lib/org", () => ({ getOrgContext: (...a: unknown[]) => getOrgContext(...a) }));

import { sweepGoldmine, sweepGoldmineForOrg } from "@/lib/goldmine";

const org = (id: string, ownerId: string) => ({ id, ownerId, goldmineAfterDays: 30, goldmineEnabled: true });

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.lead.findMany.mockResolvedValue([{ id: "lead_1" }, { id: "lead_2" }]);
  prismaMock.lead.updateMany.mockResolvedValue({ count: 2 });
  prismaMock.leadActivity.createMany.mockResolvedValue({ count: 2 });
});

describe("nightly Goldmine sweep", () => {
  it("moves the aged leads of an owner who works in their own team", async () => {
    prismaMock.organization.findMany.mockResolvedValue([org("team_a", "owner_a")]);
    getOrgContext.mockResolvedValue({ organizationId: "team_a" });
    expect(await sweepGoldmine()).toEqual({ moved: 2, orgs: 1 });
    expect(prismaMock.lead.updateMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.lead.updateMany.mock.calls[0][0].data).toMatchObject({ pipeline: "goldmine", organizationId: "team_a" });
  });

  it("leaves a personal team alone while its owner works in an upline's team", async () => {
    prismaMock.organization.findMany.mockResolvedValue([org("personal", "agent"), org("team_a", "owner_a")]);
    getOrgContext.mockImplementation(async (userId: string) =>
      userId === "agent" ? { organizationId: "upline_team" } : { organizationId: "team_a" },
    );
    expect(await sweepGoldmine()).toEqual({ moved: 2, orgs: 2 });
    // Only team_a's owner had leads looked up and moved; the agent's were never touched.
    expect(prismaMock.lead.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.lead.findMany.mock.calls[0][0].where.assignedUserId).toBe("owner_a");
    expect(prismaMock.lead.updateMany).toHaveBeenCalledTimes(1);
  });

  it("still sweeps when the owner's active team can't be resolved", async () => {
    prismaMock.organization.findMany.mockResolvedValue([org("team_a", "owner_a")]);
    getOrgContext.mockResolvedValue(null);
    expect((await sweepGoldmine()).moved).toBe(2);
  });
});

describe("page-load Goldmine sweep", () => {
  it("applies the same rule", async () => {
    prismaMock.organization.findUnique.mockResolvedValue(org("personal_2", "agent_2"));
    getOrgContext.mockResolvedValue({ organizationId: "upline_team" });
    expect(await sweepGoldmineForOrg("personal_2")).toBe(0);
    expect(prismaMock.lead.updateMany).not.toHaveBeenCalled();
  });
});

import { describe, it, expect, vi, beforeEach } from "vitest";

// pollMetaLeads with Graph (fetch), the database and ingest mocked — pins the
// lookback filter, pagination, per-form error isolation and dry-run behaviour.

const { createMany, cursorUpsert } = vi.hoisted(() => ({
  createMany: vi.fn(async () => ({ count: 1 })),
  cursorUpsert: vi.fn(async () => ({})),
}));
// A form saved switched off two days ago that nobody linked.
const waitingMapping = { formId: "WAIT", formName: "Jace Jensen - new form", packageId: "blue-collar-iul", ownerUserId: null, fieldMapping: {}, enabled: false, pageConnection: { pageId: "P", pageName: "ABCA", pageAccessToken: "stored" } };
const mappings = [
  { formId: "F1", formName: "Jace form", packageId: "blue-collar-iul", ownerUserId: "U1", fieldMapping: {}, pageConnection: { pageId: "P", pageAccessToken: "stored" } },
  { formId: "F2", formName: "Broken form", packageId: "blue-collar-iul", ownerUserId: null, fieldMapping: {}, pageConnection: { pageId: "P", pageAccessToken: "stored" } },
];
vi.mock("@/lib/prisma", () => ({
  isDatabaseConfigured: true,
  prisma: {
    metaFormMapping: {
      findMany: vi.fn(async ({ where }: any = {}) => {
        if (where?.enabled === false) return [waitingMapping];
        if (where?.formId) return [{ formId: where.formId, formName: "EW - Blue Collar Lead Form 12/03", packageId: "blue-collar-iul", ownerUserId: null, fieldMapping: {}, pageConnection: { pageId: "P", pageAccessToken: "stored" } }];
        return mappings;
      }),
      createMany,
    },
    metaPageConnection: {
      findMany: vi.fn(async () => [{ id: "PC", pageId: "P", pageName: "ABCA", pageAccessToken: "stored" }]),
      findUnique: vi.fn(async ({ where }: any) =>
        where.pageId === "P" ? { id: "PC", pageId: "P", pageName: "ABCA", pageAccessToken: "stored", enabled: true } : null,
      ),
    },
    user: { findMany: vi.fn(async () => [{ email: "admin@advertisely.io" }]) },
    lead: {
      findMany: vi.fn(async () => [{ externalId: "L1" }]),
      findUnique: vi.fn(async ({ where }: any) => (where.externalId === "L1" ? { id: "stored" } : null)),
    },
    distributionCursor: { findMany: vi.fn(async () => []), upsert: cursorUpsert },
  },
}));
vi.mock("@/lib/metaAds", () => ({
  systemUserPageToken: vi.fn(async () => "page-token"),
  listLeadForms: vi.fn(async () => [
    { id: "F1", name: "Jace form", status: "ACTIVE" },
    { id: "NEW", name: "Nurse form", status: "ACTIVE" },
    { id: "QUIET", name: "No leads", status: "ACTIVE" },
    { id: "OLD", name: "Archived", status: "ARCHIVED" },
  ]),
}));
const sendUnlinkedFormsEmail = vi.fn(async () => undefined);
vi.mock("@/lib/email", () => ({ isEmailConfigured: true, sendUnlinkedFormsEmail }));
const ingestLeadFromFields = vi.fn(async (o: any) => (o.externalId === "L1" ? { status: "skipped_duplicate" } : { status: "ingested" }));
const findFormLeadCopy = vi.fn(async (_form: string, phone: string) => (phone === "5550002" ? { id: "copy" } : null));
vi.mock("@/lib/leadIngest", () => ({ ingestLeadFromFields, findFormLeadCopy }));

const lead = (id: string) => ({ id, created_time: "2026-11-04T12:00:00+0000", form_id: "F1", field_data: [{ name: "full_name", values: ["Pat"] }] });
let urls: string[];

beforeEach(() => {
  urls = [];
  ingestLeadFromFields.mockClear();
  createMany.mockClear();
  sendUnlinkedFormsEmail.mockClear();
  cursorUpsert.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    urls.push(url);
    if (url.includes("/QUIET/")) return { ok: true, json: async () => ({ data: [] }) } as Response;
    if (url.includes("/HOUSE?")) {
      return { ok: true, json: async () => ({ name: "EW - Blue Collar Lead Form 12/03", questions: [{ key: "what_is_your_beneficiary's_name?", label: "What is your beneficiary's name?" }] }) } as Response;
    }
    if (url.includes("/WAIT/")) {
      const old = "2026-11-04T12:00:00+0000";
      const at = (id: string, phone: string, created_time = old) => ({ id, created_time, field_data: [{ name: "phone_number", values: [phone] }] });
      // L1 is stored by its Meta id, the second by its connector copy, the third is missing, the last is too new to judge.
      return { ok: true, json: async () => ({ data: [at("L1", "5550001"), at("W2", "5550002"), at("W3", "5550003"), at("W4", "5550004", new Date().toISOString())] }) } as Response;
    }
    if (url.includes("/NEW?")) {
      return { ok: true, json: async () => ({ name: "Nurse form", questions: [{ key: "full_name", label: "Name" }, { key: "what_is_your_age_range?", label: "What's your age range?" }] }) } as Response;
    }
    if (url.includes("/F2/")) return { ok: false, status: 400, json: async () => ({ error: { message: "no access" } }) } as Response;
    if (url.includes("after=cursor")) return { ok: true, json: async () => ({ data: [lead("L3")] }) } as Response;
    return { ok: true, json: async () => ({ data: [lead("L1"), lead("L2")], paging: { next: "https://graph.facebook.com/v20.0/F1/leads?after=cursor" } }) } as Response;
  }));
});

describe("pollMetaLeads", () => {
  it("pulls every page of recent leads, dedupes, and isolates a failing form", async () => {
    const { pollMetaLeads } = await import("@/lib/metaLeadPoll");
    const [f1, f2] = await pollMetaLeads();
    const filter = JSON.parse(new URL(urls[0]).searchParams.get("filtering")!);
    expect(filter[0]).toMatchObject({ field: "time_created", operator: "GREATER_THAN" });
    expect(new URL(urls[0]).searchParams.get("access_token")).toBe("page-token");
    expect(f1).toMatchObject({ found: 3, ingested: 2, duplicates: 1, skipped: 0 });
    expect(ingestLeadFromFields).toHaveBeenCalledWith(expect.objectContaining({ externalId: "L2", ownerUserId: "U1", flat: { full_name: "Pat" } }));
    expect(f2).toMatchObject({ found: 0, error: "no access" });
  });

  it("dry run lists ids and what's already stored without ingesting", async () => {
    const { pollMetaLeads } = await import("@/lib/metaLeadPoll");
    const [f1] = await pollMetaLeads({ dryRun: true });
    expect(ingestLeadFromFields).not.toHaveBeenCalled();
    expect(f1.leads?.map((l) => [l.id, l.known])).toEqual([["L1", true], ["L2", false], ["L3", false]]);
  });
});

describe("findUnlinkedForms", () => {
  it("saves a form getting leads switched off, with fields suggested, and emails admins", async () => {
    const { findUnlinkedForms } = await import("@/lib/metaLeadPoll");
    const found = await findUnlinkedForms();
    expect(found).toEqual([{ formId: "NEW", formName: "Nurse form", pageName: "ABCA", leads: 3, autoLinked: false }]);
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany.mock.calls[0][0].data[0]).toMatchObject({
      formId: "NEW",
      enabled: false,
      pageConnectionId: "PC",
      fieldMapping: { "what_is_your_age_range?": "age" },
    });
    expect(sendUnlinkedFormsEmail).toHaveBeenCalledTimes(1);
    expect(sendUnlinkedFormsEmail).toHaveBeenCalledWith({ toEmail: "admin@advertisely.io", forms: found, kind: "needs-link" });
  });
});

describe("flagUnlinkedForm", () => {
  it("saves the form and emails admins when a lead arrives on it", async () => {
    const { flagUnlinkedForm } = await import("@/lib/metaLeadPoll");
    const form = await flagUnlinkedForm("P", "NEW");
    expect(form).toEqual({ formId: "NEW", formName: "Nurse form", pageName: "ABCA", leads: 3, autoLinked: false });
    expect(createMany.mock.calls[0][0].data[0]).toMatchObject({ enabled: false, pageConnectionId: "PC" });
    expect(sendUnlinkedFormsEmail).toHaveBeenCalledTimes(1);
  });

  it("stays quiet when another lead already flagged the form", async () => {
    createMany.mockResolvedValueOnce({ count: 0 });
    const { flagUnlinkedForm } = await import("@/lib/metaLeadPoll");
    expect(await flagUnlinkedForm("P", "NEW")).toBeNull();
    expect(sendUnlinkedFormsEmail).not.toHaveBeenCalled();
  });

  it("ignores a Page that isn't connected", async () => {
    const { flagUnlinkedForm } = await import("@/lib/metaLeadPoll");
    expect(await flagUnlinkedForm("OTHER", "NEW")).toBeNull();
    expect(createMany).not.toHaveBeenCalled();
  });
});

describe("house forms link themselves", () => {
  it("tells our own form names from a client's", async () => {
    const { isHouseForm } = await import("@/lib/metaLeadPoll");
    expect(isHouseForm("EW - Blue Collar Lead Form 12/03 v2 of 11/11")).toBe(true);
    expect(isHouseForm("EWWS - Nurse Lead Form 11/23 v10")).toBe(true);
    expect(isHouseForm("ABCA - Instant Form 11/29 v1")).toBe(true);
    expect(isHouseForm("Jace Jensen - ER Blue Collar Lead Form 11/02")).toBe(false);
    expect(isHouseForm("EWING Smith - Lead Form")).toBe(false);
    expect(isHouseForm("ER - Lineman Lead Form Master")).toBe(false);
  });

  it("links a new house form on the spot, pulls its leads and says so", async () => {
    const { flagUnlinkedForm } = await import("@/lib/metaLeadPoll");
    const form = await flagUnlinkedForm("P", "HOUSE");
    expect(createMany.mock.calls[0][0].data[0]).toMatchObject({ formId: "HOUSE", enabled: true, fieldMapping: {} });
    expect(form).toMatchObject({ formId: "HOUSE", autoLinked: true, leads: 3 });
    // Its leads came in through the normal rotation (no owner).
    expect(ingestLeadFromFields).toHaveBeenCalledWith(expect.objectContaining({ externalId: "L2", ownerUserId: null }));
    expect(sendUnlinkedFormsEmail).toHaveBeenCalledWith(expect.objectContaining({ kind: "linked" }));
  });
});

describe("remindWaitingLeads", () => {
  it("reminds about a switched-off form holding leads we don't have, once per window", async () => {
    const { remindWaitingLeads } = await import("@/lib/metaLeadPoll");
    const waiting = await remindWaitingLeads();
    // Only W3 counts: L1 and W2 are stored, W4 is inside the grace period.
    expect(waiting).toEqual([{ formId: "WAIT", formName: "Jace Jensen - new form", pageName: "ABCA", leads: 1, autoLinked: false }]);
    expect(sendUnlinkedFormsEmail).toHaveBeenCalledWith({ toEmail: "admin@advertisely.io", forms: waiting, kind: "still-waiting" });
    expect(cursorUpsert).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "alert:meta-waiting:WAIT" } }));
    expect(ingestLeadFromFields).not.toHaveBeenCalled();
  });
});

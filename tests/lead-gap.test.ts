import { describe, it, expect } from "vitest";
import { findLeadGaps, leadsFromActions } from "@/lib/leadGapAlarm";

const c = (campaignId: string, metaLeads: number) => ({ account: "1", campaignId, campaignName: `Campaign ${campaignId}`, metaLeads });

describe("missing-leads alarm", () => {
  it("flags a campaign whose leads never arrive (the ABCA 11/29 form case)", () => {
    const gaps = findLeadGaps([c("abca-form", 7)], new Map());
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ campaignId: "abca-form", metaLeads: 7, arrived: 0 });
  });

  it("ignores the normal few-percent gap from repeat submitters and duplicates", () => {
    expect(findLeadGaps([c("ew", 73), c("nurse", 173)], new Map([["ew", 68], ["nurse", 169]]))).toEqual([]);
  });

  it("ignores tiny counts that could be one or two repeats", () => {
    expect(findLeadGaps([c("small", 2)], new Map())).toEqual([]);
  });

  it("flags a big campaign that lost more than half its leads", () => {
    expect(findLeadGaps([c("half", 20)], new Map([["half", 9]]))).toHaveLength(1);
    expect(findLeadGaps([c("ok", 20)], new Map([["ok", 11]]))).toEqual([]);
  });

  it("counts Meta's lead action, falling back to the form or pixel lead types", () => {
    expect(leadsFromActions([{ action_type: "lead", value: "5" }, { action_type: "onsite_conversion.lead_grouped", value: "5" }])).toBe(5);
    expect(leadsFromActions([{ action_type: "offsite_conversion.fb_pixel_lead", value: "3" }])).toBe(3);
    expect(leadsFromActions(undefined)).toBe(0);
  });
});

import { describe, it, expect } from "vitest";
import { ageFromAnswer, mapCsvToLeads } from "@/lib/leadImport";
import { mapLeadFields, suggestField } from "@/lib/meta";

// Pure unit tests — no DB, no network. Cover the age-range → age mapping that
// was leaving Meta/CSV leads with a null age.

describe("ageFromAnswer", () => {
  it("parses age ranges to their lower bound (hyphen + en-dash)", () => {
    expect(ageFromAnswer("18-29")).toBe(18);
    expect(ageFromAnswer("30–39")).toBe(30); // en-dash
    expect(ageFromAnswer("40–49")).toBe(40);
    expect(ageFromAnswer("50+")).toBe(50);
  });
  it("passes through a plain number", () => {
    expect(ageFromAnswer("44")).toBe(44);
  });
  it("returns null for empty/garbage/out-of-range", () => {
    expect(ageFromAnswer("")).toBeNull();
    expect(ageFromAnswer(null)).toBeNull();
    expect(ageFromAnswer(undefined)).toBeNull();
    expect(ageFromAnswer("abc")).toBeNull();
    expect(ageFromAnswer("5")).toBeNull();   // below 13
    expect(ageFromAnswer("200")).toBeNull(); // above 120
  });
});

describe("mapLeadFields age handling", () => {
  const baseFlat = { full_name: "Jane Doe", phone_number: "5551234567", state: "TX" };

  it("maps an explicitly-mapped age question (as a range) to the lower bound", () => {
    const { standardized } = mapLeadFields(
      { ...baseFlat, your_age: "40–49" },
      { your_age: "age" },
    );
    expect(standardized.age).toBe(40);
  });

  it("FALLBACK: derives age from an age-like field even when the form didn't map it", () => {
    const { standardized } = mapLeadFields(
      { ...baseFlat, age_range: "50+" }, // not in fieldMapping
      {},
    );
    expect(standardized.age).toBe(50);
  });

  it("leaves age undefined when there is no age field at all", () => {
    const { standardized } = mapLeadFields(baseFlat, {});
    expect(standardized.age).toBeUndefined();
  });
});

describe("mapCsvToLeads age handling", () => {
  it("maps the 'Age Range' column to age", () => {
    const rows = [
      ["Name", "Email", "Phone", "State", "Age Range"],
      ["Jane Doe", "jane@example.test", "5551234567", "Texas", "40–49"],
    ];
    const { leads } = mapCsvToLeads(rows);
    expect(leads[0].age).toBe(40);
    expect((leads[0].rawFormData as any).ageRange).toBe("40–49"); // range still preserved
  });
});

describe("form answers that used to be stored wrong (Dec 3 2026)", () => {
  const flat = {
    full_name: "Pat Lead",
    email: "pat@example.com",
    phone_number: "+15550001111",
    state: "TX",
    "what_is_your_beneficiary's_name?": "Sam Other",
    "what_is_your_gross_monthly_income?": "$3,000 - $5,000",
    "does_anyone_else_in_your_household_help_with_the_bills?": "Yes",
  };

  it("never suggests a beneficiary's name as the lead's name", () => {
    expect(suggestField("what_is_your_beneficiary's_name?", "What is your beneficiary's name?")).toBeNull();
    expect(suggestField("does_anyone_else_in_your_household_help_with_the_bills?", "Does anyone else in your household help with the bills?")).toBeNull();
    expect(suggestField("household_income", "What's your current household income?")).toBe("income");
    expect(suggestField("_what's_your_age_range?", "")).toBe("age");
    expect(suggestField("what_is_your_gross_monthly_income?", "")).toBe("income");
  });

  it("keeps the lead's own name even when a question is mapped to name", () => {
    const { standardized } = mapLeadFields(flat, { "what_is_your_beneficiary's_name?": "name" });
    expect(standardized.name).toBe("Pat Lead");
  });

  it("uses a mapped name when Meta sent none", () => {
    const { full_name: _drop, ...noName } = flat;
    const { standardized } = mapLeadFields({ ...noName, "your_name?": "Pat Typed" }, { "your_name?": "name" });
    expect(standardized.name).toBe("Pat Typed");
  });

  it("reads an income range as its lower bound and ignores answers with no number", () => {
    const { standardized } = mapLeadFields(flat, {
      "what_is_your_gross_monthly_income?": "income",
      "does_anyone_else_in_your_household_help_with_the_bills?": "income",
    });
    expect(standardized.income).toBe(3000);
  });
});

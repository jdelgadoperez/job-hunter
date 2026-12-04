import { describe, expect, it } from "vitest";
import {
  describeRequirement,
  extractLicenseRequirement,
  formatCredentials,
  licenseStatus,
  normalizeCredentials,
  suggestCredentials,
} from "./licenses";

describe("extractLicenseRequirement", () => {
  it.each([
    ["Must be licensed in the state of California.", ["California"]],
    ["Requires an active RN license in Texas or Oklahoma", ["Texas", "Oklahoma"]],
    ["Licensed Veterinary Technician in Oregon required", ["Oregon"]],
    ["California Licensed Veterinary Technician", ["California"]],
    ["Active Oregon-licensed CPA preferred", ["Oregon"]],
    ["You hold a New York state license", ["New York"]],
    ["Licensed in West Virginia", ["West Virginia"]],
    ["Must be licensed in CA", ["California"]],
    ["Licensed to practice in Ontario", ["Ontario"]],
    ["Registered Veterinary Technician, Washington registered", ["Washington"]],
    ["Licensed in TX, OK or NM", ["Texas", "Oklahoma", "New Mexico"]],
    ["We are seeking an RN licensed in California.", ["California"]],
    ["Licensing in Texas required", ["Texas"]],
  ])("reads %j", (text, jurisdictions) => {
    expect(extractLicenseRequirement(text)).toEqual({
      jurisdictions,
      anyJurisdiction: false,
      compact: false,
    });
  });

  it("reads any-state and compact requirements", () => {
    expect(extractLicenseRequirement("Active license in any U.S. state")).toMatchObject({
      anyJurisdiction: true,
    });
    expect(extractLicenseRequirement("Multistate licensing accepted")).toMatchObject({
      compact: true,
    });
    expect(extractLicenseRequirement("Multistate license (NLC) accepted")).toMatchObject({
      compact: true,
      jurisdictions: [],
    });
  });

  it.each([
    "We are a remote-first company with offices in Florida and Texas.",
    "Acme is licensed by the New York Department of Financial Services.",
    "We're licensed in California and 40 other states as a lender.",
    "Must be licensed in good standing.",
    "Experience with license management tools; based in Austin, Texas.",
    "Software license compliance in Oracle environments",
    "Licensed in good standing as an RN, LPN, or PA.",
    "Active license in good standing OR eligible for licensure within 90 days.",
    "Must have a valid driver's license in the state of Texas.",
    "CDL license in Ohio preferred.",
  ])("finds no requirement in %j", (text) => {
    expect(extractLicenseRequirement(text)).toBeUndefined();
  });
});

describe("licenseStatus", () => {
  const fl = [{ name: "CVT", jurisdictions: ["Florida"] }];
  const req = (jurisdictions: string[], extra = {}) => ({
    jurisdictions,
    anyJurisdiction: false,
    compact: false,
    ...extra,
  });

  it("is unknown when the user listed no credentials or jurisdictions", () => {
    expect(licenseStatus(req(["California"]), [])).toBe("unknown");
    expect(licenseStatus(req(["California"]), [{ name: "CVT", jurisdictions: [] }])).toBe(
      "unknown",
    );
  });

  it("is met by a matching jurisdiction, any-state, or a compact license", () => {
    expect(licenseStatus(req(["California", "Florida"]), fl)).toBe("met");
    expect(licenseStatus(req([], { anyJurisdiction: true }), fl)).toBe("met");
    expect(
      licenseStatus(req(["Texas"], { compact: true }), [
        { name: "RN", jurisdictions: ["Multistate compact"] },
      ]),
    ).toBe("met");
  });

  it("is unmet when a named jurisdiction isn't held", () => {
    expect(licenseStatus(req(["California"]), fl)).toBe("unmet");
  });

  it("doesn't flag a compact-only requirement", () => {
    expect(licenseStatus(req([], { compact: true }), fl)).toBe("unknown");
  });
});

describe("describeRequirement", () => {
  it("lists jurisdictions in plain words", () => {
    const base = { anyJurisdiction: false, compact: false };
    expect(describeRequirement({ ...base, jurisdictions: ["California"] })).toBe(
      "a license in California",
    );
    expect(describeRequirement({ ...base, jurisdictions: ["Texas", "Ohio"], compact: true })).toBe(
      "a license in Texas, Ohio or a multistate compact",
    );
    expect(describeRequirement({ ...base, jurisdictions: [], anyJurisdiction: true })).toBe(
      "a license in any state",
    );
    expect(describeRequirement({ ...base, jurisdictions: [] })).toBe("a license");
  });
});

describe("suggestCredentials", () => {
  it("finds credentials with the jurisdictions on the same line", () => {
    const resume = [
      "Certified Veterinary Technician (CVT), State of Florida",
      "RN, multistate compact license; Georgia",
      "Led the pe team", // short all-caps names only match in caps
    ].join("\n");
    expect(suggestCredentials(resume)).toEqual([
      { name: "CVT", jurisdictions: ["Florida"] },
      { name: "RN", jurisdictions: ["Georgia", "Multistate compact"] },
    ]);
  });

  it("ignores two-letter words on the line (addresses, the credential itself)", () => {
    expect(suggestCredentials("PA-C, NCCPA certified\nRN, BSN — Boston, MA")).toEqual([
      { name: "PA-C", jurisdictions: [] },
      { name: "RN", jurisdictions: [] },
    ]);
  });

  it("finds nothing in a resume without credentials", () => {
    expect(suggestCredentials("Senior engineer. TypeScript, Node.js")).toEqual([]);
  });
});

describe("normalizeCredentials", () => {
  it("normalizes names and jurisdictions and merges duplicates", () => {
    expect(
      normalizeCredentials([
        { name: " CVT ", jurisdictions: ["fl", "US-FL"] },
        { name: "CVT", jurisdictions: ["Georgia"] },
        { name: "RN", jurisdictions: ["compact", "CA-ON"] },
      ]),
    ).toEqual([
      { name: "CVT", jurisdictions: ["Florida", "Georgia"] },
      { name: "RN", jurisdictions: ["Multistate compact", "Ontario"] },
    ]);
  });

  it.each([
    [{}, "array"],
    [[{ jurisdictions: [] }], "name"],
    [[{ name: "RN" }], "jurisdictions array"],
    [[{ name: "RN", jurisdictions: ["Atlantis"] }], "unknown jurisdiction: Atlantis"],
  ])("rejects %j", (input, message) => {
    expect(() => normalizeCredentials(input)).toThrow(message);
  });
});

describe("formatCredentials", () => {
  it("formats for prompts", () => {
    expect(
      formatCredentials([
        { name: "CVT", jurisdictions: ["Florida"] },
        { name: "CPA", jurisdictions: [] },
      ]),
    ).toBe("CVT (Florida); CPA");
  });
});

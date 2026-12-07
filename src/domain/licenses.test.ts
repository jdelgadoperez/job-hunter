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
    ["Experience with software licensing. Must be licensed in Ohio.", ["Ohio"]],
    ["Licensed Vet Tech in Ohio; software license management a plus", ["Ohio"]],
    ["Vet tech license in Ohio required", ["Ohio"]],
    ["Insurance producer license in Texas required", ["Texas"]],
    ["Professional engineer license in Texas", ["Texas"]],
    ["Real estate license in Florida", ["Florida"]],
    ["Radiologic technology license in California required", ["California"]],
    ["Must maintain license compliance in the state of Ohio", ["Ohio"]],
    ["Life and health license sales role in Texas", ["Texas"]],
    ["Employer covers license fees in Ohio", ["Ohio"]],
    ["Must obtain a vendor license in Ohio", ["Ohio"]],
    ["Patent license in Virginia required", ["Virginia"]],
    ["Texas license management required", ["Texas"]],
    ["Active Ohio license management experience preferred", ["Ohio"]],
    ["Valid license management in good standing; licensed in Ohio", ["Ohio"]],
    ["Keep your license management current in Texas", ["Texas"]],
    ["Requires an active Ohio license and software licensing knowledge.", ["Ohio"]],
    ["Third-party license in Texas required", ["Texas"]],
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
    expect(extractLicenseRequirement("Multistate license contract position in Texas")).toEqual({
      jurisdictions: ["Texas"],
      anyJurisdiction: false,
      compact: true,
    });
  });

  it.each([
    "We are a remote-first company with offices in Ohio and Texas.",
    "Acme is licensed by the New York Department of Financial Services.",
    "We're licensed in California and 40 other states as a lender.",
    "Must be licensed in good standing.",
    "Experience with license management tools; based in Austin, Texas.",
    "Software license compliance in Oracle environments",
    "Licensed in good standing as an RN, LPN, or PA.",
    "Active license in good standing OR eligible for licensure within 90 days.",
    "Must have a valid driver's license in the state of Texas.",
    "CDL license in Ohio preferred.",
    // Licensing as a business, product or legal activity, not a credential (#228).
    "Experience with software licensing in California and Oregon.",
    "Own software licensing in the US, focused on Texas customers.",
    "Experience with enterprise software licensing models in any state.",
    "Familiarity with open-source licensing in Georgia.",
    "Opensource licensing in Georgia",
    "Drive licensing revenue in Florida and Georgia.",
    "SaaS licensing from Washington HQ",
    "Experience with software license management in Ohio",
    "Experience with license management in Ohio",
    "Negotiate licensing fees in Texas.",
    "Product licensing in Texas",
    "Content licensing in California",
    "Technology licensing in Texas",
    "Patent licensing in California",
    "Review licensing contracts in New York.",
    "Enterprise license in Texas required",
    "Cloud and subscription licensing in Ohio",
    "Run license servers and license tracking for our Ohio office.",
    "End-user license terms reviewed in California.",
    "Own license management for our Texas and California offices.",
    "Negotiate licensing and royalty agreements in New York.",
    "Manage software\u2013licensing in Texas",
    "Negotiate IP licensing agreements with partners in New York.",
    "Track SaaS license spend and license keys across Texas offices.",
  ])("finds no requirement in %j", (text) => {
    expect(extractLicenseRequirement(text)).toBeUndefined();
  });
});

describe("licenseStatus", () => {
  const oh = [{ name: "CVT", jurisdictions: ["Ohio"] }];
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
    expect(licenseStatus(req(["California", "Ohio"]), oh)).toBe("met");
    expect(licenseStatus(req([], { anyJurisdiction: true }), oh)).toBe("met");
    expect(
      licenseStatus(req(["Texas"], { compact: true }), [
        { name: "RN", jurisdictions: ["Multistate compact"] },
      ]),
    ).toBe("met");
  });

  it("is unmet when a named jurisdiction isn't held", () => {
    expect(licenseStatus(req(["California"]), oh)).toBe("unmet");
  });

  it("doesn't flag a compact-only requirement", () => {
    expect(licenseStatus(req([], { compact: true }), oh)).toBe("unknown");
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
      "Certified Veterinary Technician (CVT), State of Ohio",
      "RN, multistate compact license; Georgia",
      "Led the pe team", // short all-caps names only match in caps
    ].join("\n");
    expect(suggestCredentials(resume)).toEqual([
      { name: "CVT", jurisdictions: ["Ohio"] },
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
        { name: " CVT ", jurisdictions: ["oh", "US-OH"] },
        { name: "CVT", jurisdictions: ["Georgia"] },
        { name: "RN", jurisdictions: ["compact", "CA-ON"] },
      ]),
    ).toEqual([
      { name: "CVT", jurisdictions: ["Ohio", "Georgia"] },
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
        { name: "CVT", jurisdictions: ["Ohio"] },
        { name: "CPA", jurisdictions: [] },
      ]),
    ).toBe("CVT (Ohio); CPA");
  });
});

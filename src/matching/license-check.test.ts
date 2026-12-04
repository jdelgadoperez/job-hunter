import { describe, expect, it } from "vitest";
import { checkLicense, withLicenseChecks } from "./license-check";

const fl = [{ name: "CVT", jurisdictions: ["Florida"] }];
const item = (title: string, description = "") => ({ posting: { title, description } });

describe("checkLicense", () => {
  it("reads the title and description", () => {
    expect(checkLicense({ title: "California Licensed Vet Tech", description: "" }, fl)).toEqual({
      requirement: { jurisdictions: ["California"], anyJurisdiction: false, compact: false },
      status: "unmet",
      description: "a license in California",
    });
    expect(checkLicense({ title: "Engineer", description: "TypeScript" }, fl)).toBeUndefined();
  });
});

describe("withLicenseChecks", () => {
  const items = [
    item("Virtual Care Technician", "Must be licensed in California."),
    item("Virtual Care Technician", "Must be licensed in Florida or Georgia."),
    item("Backend Engineer", "TypeScript"),
  ];

  it("annotates each match that states a requirement", () => {
    const checked = withLicenseChecks(items, fl);
    expect(checked.map((c) => c.license?.status)).toEqual(["unmet", "met", undefined]);
  });

  it("hides only unmet matches when asked", () => {
    expect(withLicenseChecks(items, fl, true)).toHaveLength(2);
  });

  it("hides nothing for a user without credentials", () => {
    const checked = withLicenseChecks(items, [], true);
    expect(checked).toHaveLength(3);
    expect(checked[0]?.license?.status).toBe("unknown");
  });
});

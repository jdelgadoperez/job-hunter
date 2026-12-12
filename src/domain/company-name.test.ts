import { describe, expect, it } from "vitest";
import { companyDisplayName } from "./company-name";

describe("companyDisplayName", () => {
  it("de-slugs, drops legal suffixes and title-cases slug words", () => {
    expect(companyDisplayName("northwind-traders-llc")).toBe("Northwind Traders");
  });

  it("keeps names that already have capitals as written", () => {
    expect(companyDisplayName("eBay")).toBe("eBay");
  });
});

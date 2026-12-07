import { describe, expect, it } from "vitest";
import { scanMethod } from "./scan-method";

describe("scanMethod", () => {
  it("names the ATS connector for a known board", () => {
    expect(scanMethod("https://boards.greenhouse.io/acme")).toBe("greenhouse");
    expect(scanMethod("https://jobs.lever.co/acme")).toBe("lever");
  });

  it("marks hosts we don't scrape as manual", () => {
    expect(scanMethod("https://www.linkedin.com/company/acme/jobs")).toBe("manual");
  });

  it("falls back to the browser for any other page", () => {
    expect(scanMethod("https://acme.com/careers")).toBe("browser");
    expect(scanMethod("not a url")).toBe("browser");
  });

  it("names the connector a scan actually used for a page the URL can't place", () => {
    expect(scanMethod("https://careers.example.com/us/en/", "phenom")).toBe("phenom");
    expect(scanMethod("https://acme.com/careers", "browser")).toBe("browser");
  });

  it("keeps the URL's own method over the postings' source", () => {
    expect(scanMethod("https://boards.greenhouse.io/acme", "phenom")).toBe("greenhouse");
    expect(scanMethod("https://www.linkedin.com/company/acme/jobs", "phenom")).toBe("manual");
  });
});

import { describe, expect, it } from "vitest";
import { explainFailure, summarizeFailure } from "./failure-message";

const PLAYWRIGHT_MISSING = `browserType.launch: Executable doesn't exist at /Users/x/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-x64/chrome-headless-shell
╔═════════════════════════════════════════════════════════════════════════╗
║ Looks like Playwright was just installed or updated.                    ║
║ Please run the following command to download new browsers:              ║
║                                                                         ║
║     npx playwright install                                              ║
╚═════════════════════════════════════════════════════════════════════════╝`;

describe("summarizeFailure", () => {
  it("names a missing scan browser instead of echoing Playwright's banner", () => {
    expect(summarizeFailure(PLAYWRIGHT_MISSING)).toEqual({
      summary: "The scan browser isn't installed.",
      missingBrowser: true,
    });
  });

  it("keeps the first meaningful line of a multi-line message", () => {
    expect(summarizeFailure("\n  HTTP 503 from board feed  \nat fetch (x.ts:1)")).toEqual({
      summary: "HTTP 503 from board feed",
      missingBrowser: false,
    });
  });

  it("strips box-drawing characters and caps the length", () => {
    expect(summarizeFailure("╔══╗ boxed ║").summary).toBe("boxed");
    const long = summarizeFailure("x".repeat(400)).summary;
    expect(long.length).toBe(160);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("explainFailure", () => {
  it("reads a 404 on a hosted board as a board that may have moved", () => {
    expect(explainFailure("unexpected status 404", "greenhouse")).toBe(
      "Job board not found (404). The company may have moved to another board.",
    );
  });

  it("reads a 404 on a company's own site as a moved page", () => {
    expect(explainFailure("unexpected status 404", "browser")).toBe(
      "Careers page not found (404). The page may have moved.",
    );
  });

  it("explains refusals, rate limits and server errors", () => {
    expect(explainFailure("unexpected status 403", "workday")).toMatch(
      /refused the request \(403\)/,
    );
    expect(explainFailure("HTTP 429", "lever")).toMatch(/rate-limiting requests \(429\)/);
    expect(explainFailure("HTTP 503 from board feed", "ashby")).toMatch(/server error \(503\)/);
  });

  it("falls back to the one-line summary when there is no status", () => {
    expect(explainFailure("page.goto: Download is starting", "browser")).toBe(
      "page.goto: Download is starting",
    );
    expect(explainFailure(PLAYWRIGHT_MISSING, "browser")).toBe("The scan browser isn't installed.");
  });
});

describe("explainFailure on a company's own site", () => {
  it("doesn't call a Phenom 404 a moved board", () => {
    expect(explainFailure("unexpected status 404", "phenom")).toMatch(/^Careers page not found/);
  });
});

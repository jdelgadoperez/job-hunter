import { describe, expect, it } from "vitest";
import { ALLOW_ALL, IDENTIFYING_USER_AGENT, parseRobots, ROBOTS_AGENT } from "./robots";

describe("parseRobots", () => {
  it("uses the * group when no group names job-hunter", () => {
    const rules = parseRobots(
      `User-agent: *\nDisallow: /private\nAllow: /private/jobs\nCrawl-delay: 2`,
    );
    expect(rules.isAllowed("/careers")).toBe(true);
    expect(rules.isAllowed("/private/x")).toBe(false);
    // The longer, more specific rule wins.
    expect(rules.isAllowed("/private/jobs/1")).toBe(true);
    expect(rules.crawlDelaySec).toBe(2);
  });

  it("prefers a group that names job-hunter, sharing lines between stacked agents", () => {
    const text = [
      "User-agent: *",
      "Disallow: /",
      "",
      "User-agent: googlebot",
      "User-agent: job-hunter",
      "Disallow: /admin",
      "Crawl-delay: 5",
    ].join("\n");
    const rules = parseRobots(text);
    expect(rules.isAllowed("/jobs/1")).toBe(true);
    expect(rules.isAllowed("/admin/x")).toBe(false);
    expect(rules.crawlDelaySec).toBe(5);
  });

  it("matches its own product token whole, not as a prefix", () => {
    const text = "User-agent: *\nDisallow: /a\n\nUser-agent: job\nDisallow: /b";
    expect(parseRobots(text).isAllowed("/b")).toBe(true);
    expect(parseRobots(text).isAllowed("/a")).toBe(false);
    const versioned = parseRobots(
      "User-agent: *\nDisallow: /\n\nUser-agent: Job-Hunter/1\nDisallow: /b",
    );
    expect(versioned.isAllowed("/jobs")).toBe(true);
  });

  it("matches wildcards and end anchors, decoded", () => {
    const rules = parseRobots(
      "User-agent: *\nDisallow: /*.pdf$\nDisallow: /*apply\nDisallow: /%7Euser",
    );
    expect(rules.isAllowed("/files/a.pdf")).toBe(false);
    expect(rules.isAllowed("/files/a.pdf?x")).toBe(true);
    expect(rules.isAllowed("/jobs/1/apply")).toBe(false);
    expect(rules.isAllowed("/~user/page")).toBe(false);
  });

  it("allows on an exact tie and on an empty Disallow; ignores comments", () => {
    const tie = parseRobots("User-agent: *\nDisallow: /jobs # no\nAllow: /jobs");
    expect(tie.isAllowed("/jobs/1")).toBe(true);
    expect(parseRobots("User-agent: *\nDisallow:").isAllowed("/anything")).toBe(true);
  });

  it("collects Sitemap lines from anywhere in the file", () => {
    const rules = parseRobots(
      "Sitemap: https://a.example/s1.xml\nUser-agent: *\nDisallow: /x\nSitemap: https://a.example/jobs.xml",
    );
    expect(rules.sitemaps).toEqual(["https://a.example/s1.xml", "https://a.example/jobs.xml"]);
  });

  it("allows everything with no file, and identifies itself", () => {
    expect(ALLOW_ALL.isAllowed("/")).toBe(true);
    expect(IDENTIFYING_USER_AGENT.startsWith(ROBOTS_AGENT)).toBe(true);
  });
});

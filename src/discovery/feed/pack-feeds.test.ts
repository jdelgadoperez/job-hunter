import { FIELD_PACKS } from "@app/domain/field-packs";
import type { JobPosting } from "@app/domain/types";
import { FakeFetcher } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import {
  isOtherPackFeedPosting,
  PACK_FEEDS,
  type PackFeedList,
  packOfFeedSource,
  resolvePackFeeds,
  usaJobsCredentials,
} from "./pack-feeds";

const fetcher = new FakeFetcher({});
const list: PackFeedList = {
  version: 1,
  jobicy: { engineering: { industry: ["engineering"] }, veterinary: { tag: ["veterinary"] } },
  usajobs: { engineering: { series: ["2210"] }, veterinary: { series: ["0704"] } },
};
const sources = (feeds: { source?: string }[]) => feeds.map((f) => f.source);
const credentials = { apiKey: "k", email: "dev@example.com" };

describe("resolvePackFeeds", () => {
  it("builds the given packs' Jobicy feeds; USAJobs only with credentials", () => {
    const engineering = new Set(["engineering"]);
    expect(sources(resolvePackFeeds({ packs: engineering, fetcher, list }))).toEqual([
      "jobicy:engineering",
    ]);
    const vet = resolvePackFeeds({
      packs: new Set(["veterinary"]),
      fetcher,
      usaJobs: credentials,
      list,
    });
    expect(sources(vet)).toEqual(["jobicy:veterinary", "usajobs:veterinary"]);
  });

  it("builds every pack for the hosted scanner, and skips Jobicy in hybrid scans", () => {
    const all = resolvePackFeeds({ packs: "all", fetcher, usaJobs: credentials, list });
    expect(sources(all)).toEqual([
      "jobicy:engineering",
      "jobicy:veterinary",
      "usajobs:engineering",
      "usajobs:veterinary",
    ]);
    const hybrid = resolvePackFeeds({ packs: "all", fetcher, hybrid: true, list });
    expect(hybrid).toEqual([]);
  });
});

describe("packOfFeedSource / isOtherPackFeedPosting", () => {
  const posting = (source: string) => ({ source }) as JobPosting;

  it("reads the pack from a pack-feed source only", () => {
    expect(packOfFeedSource("jobicy:veterinary")).toBe("veterinary");
    expect(packOfFeedSource("usajobs:legal")).toBe("legal");
    expect(packOfFeedSource("greenhouse")).toBeUndefined();
    expect(packOfFeedSource("other:legal")).toBeUndefined();
    expect(packOfFeedSource("jobicy:")).toBeUndefined();
  });

  it("flags pack-feed postings from packs outside the set", () => {
    const packs = new Set(["engineering"]);
    expect(isOtherPackFeedPosting(posting("jobicy:veterinary"), packs)).toBe(true);
    expect(isOtherPackFeedPosting(posting("jobicy:engineering"), packs)).toBe(false);
    expect(isOtherPackFeedPosting(posting("greenhouse"), packs)).toBe(false);
  });
});

describe("usaJobsCredentials", () => {
  it("needs both the key and the email", () => {
    expect(usaJobsCredentials({})).toBeUndefined();
    expect(usaJobsCredentials({ JOB_HUNTER_USAJOBS_API_KEY: "k" })).toBeUndefined();
    expect(
      usaJobsCredentials({
        JOB_HUNTER_USAJOBS_API_KEY: " k ",
        JOB_HUNTER_USAJOBS_EMAIL: "dev@example.com",
      }),
    ).toEqual(credentials);
  });
});

describe("bundled pack feeds", () => {
  const known = new Set(FIELD_PACKS.map((p) => p.id));

  it("only names known packs, each with a non-empty query", () => {
    for (const [packId, query] of Object.entries(PACK_FEEDS.jobicy)) {
      expect(known.has(packId), packId).toBe(true);
      const values = (query.industry?.length ?? 0) + (query.tag?.length ?? 0);
      // Jobicy silently drops a filter with too many values (seen with 12), returning every job.
      expect(values, packId).toBeGreaterThan(0);
      expect(values, packId).toBeLessThanOrEqual(6);
    }
    for (const [packId, { series }] of Object.entries(PACK_FEEDS.usajobs)) {
      expect(known.has(packId), packId).toBe(true);
      for (const code of series) expect(code).toMatch(/^\d{4}$/);
    }
  });
});

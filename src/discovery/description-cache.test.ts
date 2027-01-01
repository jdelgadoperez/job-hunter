import { describe, expect, it } from "vitest";
import {
  type CachedDescription,
  descriptionFingerprint,
  MemoryDescriptionCache,
  planDetailFetches,
} from "./description-cache";

const NOW = new Date("2026-12-03T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

const job = (n: number, title = `Role ${n}`) => ({
  url: `https://acme.example/job/${n}`,
  fingerprint: descriptionFingerprint({ title, location: "Remote" }),
});

const entry = (n: number, fetchedAt: Date, title = `Role ${n}`): [string, CachedDescription] => [
  `https://acme.example/job/${n}`,
  {
    fingerprint: descriptionFingerprint({ title, location: "Remote" }),
    description: `desc ${n}`,
    fetchedAt,
  },
];

describe("descriptionFingerprint", () => {
  it("changes when the title or location changes", () => {
    const base = descriptionFingerprint({ title: "Engineer", location: "Remote" });
    expect(descriptionFingerprint({ title: "Engineer", location: "Remote" })).toBe(base);
    expect(descriptionFingerprint({ title: "Sr Engineer", location: "Remote" })).not.toBe(base);
    expect(descriptionFingerprint({ title: "Engineer", location: "NYC" })).not.toBe(base);
    expect(descriptionFingerprint({ title: "Engineer" })).not.toBe(base);
  });

  it("holds no NUL, which a Postgres text column rejects", () => {
    expect(descriptionFingerprint({ title: "Engineer", location: "Remote" })).not.toContain("\0");
    expect(descriptionFingerprint({ title: "Engineer" })).not.toContain("\0");
  });
});

describe("planDetailFetches", () => {
  it("fetches new and changed jobs and reuses fresh unchanged ones", () => {
    const cached = new Map([entry(1, daysAgo(1)), entry(2, daysAgo(1), "Old title")]);
    const plan = planDetailFetches([job(1), job(2), job(3)], cached, NOW);
    expect(plan.fetch.map((j) => j.url)).toEqual([job(2).url, job(3).url]);
    expect(plan.reuse).toEqual([{ job: job(1), description: "desc 1" }]);
  });

  it("refreshes stale entries oldest first, up to the per-board cap", () => {
    const jobs = Array.from({ length: 12 }, (_, i) => job(i));
    // All stale (8-19 days old); job 11 is the oldest.
    const cached = new Map(jobs.map((_, i) => entry(i, daysAgo(8 + i))));
    const plan = planDetailFetches(jobs, cached, NOW);
    // Cap is max(10, ceil(12 / 7)) = 10: the 10 oldest refresh, the 2 newest reuse their cache.
    expect(plan.fetch).toHaveLength(10);
    expect(plan.fetch[0]?.url).toBe(job(11).url);
    expect(plan.reuse.map((r) => r.job.url).sort()).toEqual([job(0).url, job(1).url].sort());
  });

  it("scales the refresh cap with board size so a big board cycles within the max age", () => {
    const jobs = Array.from({ length: 280 }, (_, i) => job(i));
    const cached = new Map(jobs.map((_, i) => entry(i, daysAgo(30))));
    // Two runs a day over 7 days: ceil(280 / 14).
    expect(planDetailFetches(jobs, cached, NOW).fetch).toHaveLength(20);
  });
});

describe("MemoryDescriptionCache", () => {
  it("round-trips entries by URL", () => {
    const cache = new MemoryDescriptionCache();
    cache.putDescriptions([{ url: "u1", fingerprint: "f", description: "d", fetchedAt: NOW }]);
    expect(cache.getDescriptions(["u1", "u2"])).toEqual(
      new Map([["u1", { fingerprint: "f", description: "d", fetchedAt: NOW }]]),
    );
  });
});

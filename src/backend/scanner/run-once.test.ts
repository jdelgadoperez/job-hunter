import type { PageRenderer } from "@app/discovery/connectors/browser";
import { FakePostingFeed } from "@app/discovery/feed/posting-feed";
import type { ScanStore } from "@app/discovery/scan-store";
import { FakeSharedViewReader } from "@app/discovery/sources/airtable";
import { AirtableSource } from "@app/discovery/sources/airtable-source";
import type { LeadSource } from "@app/discovery/sources/types";
import type { JobPosting } from "@app/domain/types";
import type { Fetcher, FetchResponse } from "@app/net/fetcher";
import type { CompanyRef } from "@app/storage/repository";
import { describe, expect, it } from "vitest";
import { runScannerOnce } from "./run-once";

class RouteFetcher implements Fetcher {
  constructor(private readonly routes: Record<string, string>) {}
  async fetch(url: string): Promise<FetchResponse> {
    const body = this.routes[url];
    return body === undefined
      ? { statusCode: 404, finalUrl: url, bodyText: "" }
      : { statusCode: 200, finalUrl: url, bodyText: body };
  }
}

class NullRenderer implements PageRenderer {
  async render(): Promise<string> {
    return "";
  }
}

function airtableData(companies: { name: string; url: string }[]): unknown {
  return {
    data: {
      table: {
        columns: [
          { id: "c1", name: "Company" },
          { id: "c2", name: "Jobs Page" },
        ],
        rows: companies.map((c, i) => ({
          id: `rec${i}`,
          cellValuesByColumnId: { c1: c.name, c2: c.url },
        })),
      },
    },
  };
}

/** A ScanStore with no real DB. Has NO saveMatchResult — proving the worker never scores. */
function fakeStore(): { store: ScanStore; saved: JobPosting[] } {
  const saved: JobPosting[] = [];
  const store: ScanStore = {
    startScan: () => 1,
    recordDirectory: (_id: number, _companies: CompanyRef[]) => ({
      newCompanies: [],
      removedCompanies: [],
    }),
    getPostingDescriptions: () => new Map(),
    savePosting: (posting) => {
      saved.push(posting);
    },
    listLivePostingsNotSeen: () => [],
    listFreshCompanyUrls: () => [],
    markPostingExpired: () => false,
    finishScan: () => {},
    recentSourceCounts: () => [],
    failScan: () => {},
  };
  return { store, saved };
}

describe("runScannerOnce", () => {
  it("crawls the shared sources (full crawl) and writes postings to the store, without scoring", async () => {
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Senior TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "TypeScript and React.",
        },
      ],
    });
    const { store, saved } = fakeStore();

    const outcome = await runScannerOnce({
      store,
      discoverDeps: {
        fetcher: new RouteFetcher({
          "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": greenhouse,
        }),
        renderer: new NullRenderer(),
        sharedViewReader: new FakeSharedViewReader(
          airtableData([{ name: "Acme", url: "https://boards.greenhouse.io/acme" }]),
        ),
        shareUrl: "https://airtable.com/appX/shrX/tblX",
        delayMs: 0,
        settings: { getSetting: () => undefined },
        sources: [new AirtableSource()],
      },
    });

    expect(outcome.postings).toHaveLength(1);
    expect(saved.map((p) => p.id)).toEqual(outcome.postings.map((p) => p.id));
  });

  it("never runs personal lead sources, so their leads can't reach the shared feed", async () => {
    const called: string[] = [];
    const personal: LeadSource = {
      name: "themuse",
      personal: true,
      fetch: async () => {
        called.push("themuse");
        return {
          leads: [
            { company: "Musey", careersUrl: "https://boards.greenhouse.io/musey", categories: [] },
          ],
          warnings: [],
        };
      },
    };
    const { store, saved } = fakeStore();

    const outcome = await runScannerOnce({
      store,
      discoverDeps: {
        fetcher: new RouteFetcher({}),
        renderer: new NullRenderer(),
        sharedViewReader: new FakeSharedViewReader(airtableData([])),
        shareUrl: "https://airtable.com/appX/shrX/tblX",
        delayMs: 0,
        settings: { getSetting: () => undefined },
        sources: [new AirtableSource(), personal],
      },
    });

    expect(called).toEqual([]);
    expect(outcome.companies.map((c) => c.company)).not.toContain("Musey");
    expect(saved).toEqual([]);
  });

  it("adds the field packs' multi-company feeds to the shared feed", async () => {
    const { store, saved } = fakeStore();
    const packPosting: JobPosting = {
      id: "p1",
      company: "Example Co",
      title: "Role",
      url: "https://jobicy.com/jobs/1",
      source: "jobicy:veterinary",
      description: "",
      remote: true,
      fetchedAt: new Date("2026-12-01T00:00:00Z"),
    };
    await runScannerOnce({
      store,
      packFeeds: [new FakePostingFeed({ postings: [packPosting], warnings: [] })],
      discoverDeps: {
        fetcher: new RouteFetcher({}),
        renderer: new NullRenderer(),
        sharedViewReader: new FakeSharedViewReader(airtableData([])),
        shareUrl: "https://airtable.com/appX/shrX/tblX",
        delayMs: 0,
        settings: { getSetting: () => undefined },
        sources: [new AirtableSource()],
      },
    });
    expect(saved.map((p) => p.source)).toEqual(["jobicy:veterinary"]);
  });
});

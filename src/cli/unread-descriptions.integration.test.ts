import type { PageRenderer } from "@app/discovery/connectors/browser";
import type { JobPosting, SkillProfile } from "@app/domain/types";
import { HeuristicScorer } from "@app/matching/heuristic-scorer";
import type { Fetcher, FetchResponse } from "@app/net/fetcher";
import { Repository } from "@app/storage/repository";
import { describe, expect, it } from "vitest";
import { runScan } from "./commands";

const profile: SkillProfile = {
  skills: ["typescript", "react"],
  roleKeywords: ["engineer"],
  categories: [],
};

const jsonLd = (description: string) =>
  `<script type="application/ld+json">${JSON.stringify({ "@type": "JobPosting", title: "Engineer", description })}</script>`;

/** Each board whose descriptions take a request per job: its list, and each job's detail. */
const BOARDS: {
  source: string;
  careersUrl: string;
  listUrl: string;
  list: (ids: string[]) => string;
  detailUrl: (id: string) => string;
  detail: (id: string, text: string) => string;
}[] = [
  {
    source: "rippling",
    careersUrl: "https://ats.rippling.com/acme/jobs",
    listUrl:
      "https://api.rippling.com/platform/api/ats/v2/board/acme/jobs?page=0&pageSize=1000&groupJobsByLocation=true",
    list: (ids) =>
      JSON.stringify({
        totalPages: 1,
        items: ids.map((id) => ({
          id,
          name: `Engineer ${id}`,
          url: `https://ats.rippling.com/acme/jobs/${id}`,
          locations: [{ name: "Berlin" }],
        })),
      }),
    detailUrl: (id) => `https://api.rippling.com/platform/api/ats/v1/board/acme/jobs/${id}`,
    detail: (_id, role) => JSON.stringify({ description: { role } }),
  },
  {
    source: "smartrecruiters",
    careersUrl: "https://careers.smartrecruiters.com/Acme",
    listUrl: "https://api.smartrecruiters.com/v1/companies/Acme/postings?limit=100&offset=0",
    list: (ids) =>
      JSON.stringify({
        totalFound: ids.length,
        content: ids.map((id) => ({
          id,
          name: `Engineer ${id}`,
          location: { fullLocation: "Berlin" },
        })),
      }),
    detailUrl: (id) => `https://api.smartrecruiters.com/v1/companies/Acme/postings/${id}`,
    detail: (id, text) =>
      JSON.stringify({
        postingUrl: `https://jobs.smartrecruiters.com/Acme/${id}-engineer`,
        jobAd: { sections: { jobDescription: { text } } },
      }),
  },
  {
    source: "bamboohr",
    careersUrl: "https://acme.bamboohr.com/careers",
    listUrl: "https://acme.bamboohr.com/careers/list",
    list: (ids) =>
      JSON.stringify({
        result: ids.map((id) => ({
          id,
          jobOpeningName: `Engineer ${id}`,
          atsLocation: { city: "Berlin" },
        })),
      }),
    detailUrl: (id) => `https://acme.bamboohr.com/careers/${id}/detail`,
    detail: (id, description) =>
      JSON.stringify({
        result: {
          jobOpening: {
            description,
            jobOpeningShareUrl: `https://acme.bamboohr.com/careers/${id}`,
          },
        },
      }),
  },
  {
    source: "breezy",
    careersUrl: "https://acme.breezy.hr",
    listUrl: "https://acme.breezy.hr/json",
    list: (ids) =>
      JSON.stringify(
        ids.map((id) => ({
          id,
          name: `Engineer ${id}`,
          url: `https://acme.breezy.hr/p/${id}-engineer`,
          location: { name: "Berlin" },
        })),
      ),
    detailUrl: (id) => `https://acme.breezy.hr/p/${id}-engineer`,
    detail: (_id, text) => jsonLd(text),
  },
];

describe.each(BOARDS)("runScan — $source descriptions that can't be read (#299)", (board) => {
  /** Scan the board listing `ids`; a job with no text in `texts` gets a failed detail request. */
  async function scan(repo: Repository, ids: string[], texts: Record<string, string>) {
    const routes: Record<string, string> = { [board.listUrl]: board.list(ids) };
    for (const [id, text] of Object.entries(texts)) {
      routes[board.detailUrl(id)] = board.detail(id, text);
    }
    const fetcher: Fetcher = {
      async fetch(url: string): Promise<FetchResponse> {
        const body = routes[url];
        return body === undefined
          ? { statusCode: 500, finalUrl: url, bodyText: "" }
          : { statusCode: 200, finalUrl: url, bodyText: body };
      },
    };
    const renderer: PageRenderer = { render: async () => "" };
    return runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(["typescript", "react"]),
        discoverDeps: {
          fetcher,
          renderer,
          sharedViewReader: { read: async () => ({}) },
          shareUrl: "",
          delayMs: 0,
          settings: { getSetting: () => undefined },
          sources: [],
          trackedCompanies: [{ careersUrl: board.careersUrl, name: "Acme" }],
        },
      },
      () => {},
    );
  }

  /** Every live posting's description, by title. No posting is stamped with scan -1. */
  const stored = (repo: Repository) =>
    Object.fromEntries(
      repo.listLivePostingsNotSeen(-1).map((p: JobPosting) => [p.title, p.description]),
    );
  const scores = (repo: Repository) =>
    Object.fromEntries(repo.listScoredPostings().map((m) => [m.posting.title, m.result.score]));

  it("keeps the stored description and score, saves a new posting anyway, and warns once", async () => {
    const repo = new Repository(":memory:");
    const text = "Build things with TypeScript and React";
    const first = await scan(repo, ["101", "102"], { "101": text, "102": text });
    expect(first.warnings).toEqual([]);
    const scored = scores(repo);

    const second = await scan(repo, ["101", "102", "103"], {});
    expect(stored(repo)).toEqual({
      "Engineer 101": text,
      "Engineer 102": text,
      "Engineer 103": "Engineer 103 — Berlin",
    });
    expect(scores(repo)).toMatchObject(scored);
    expect(second.expired).toBe(0);
    expect(second.warnings).toEqual([
      { source: "Acme", message: "3 of 3 jobs had no readable description" },
    ]);
  });

  it("replaces the stored description once it can be read again", async () => {
    const repo = new Repository(":memory:");
    await scan(repo, ["101"], {});
    await scan(repo, ["101"], { "101": "First text" });
    const outcome = await scan(repo, ["101"], { "101": "Edited text" });
    expect(stored(repo)).toEqual({ "Engineer 101": "Edited text" });
    expect(outcome.warnings).toEqual([]);
  });

  it("still expires a closed job when other descriptions fail", async () => {
    const repo = new Repository(":memory:");
    await scan(repo, ["101", "102"], { "101": "One", "102": "Two" });
    const outcome = await scan(repo, ["101"], {});
    expect(outcome.expired).toBe(1);
    expect(stored(repo)).toEqual({ "Engineer 101": "One" });
  });
});

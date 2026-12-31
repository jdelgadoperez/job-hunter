import { makeCompanyId } from "@app/discovery/company-id";
import type { PageRenderer } from "@app/discovery/connectors/browser";
import type { DiscoverDeps } from "@app/discovery/discover";
import { JobBoardFeed } from "@app/discovery/feed/job-board-feed";
import { FakePostingFeed } from "@app/discovery/feed/posting-feed";
import { makePostingId } from "@app/discovery/posting-id";
import { FakeSharedViewReader } from "@app/discovery/sources/airtable";
import { AirtableSource } from "@app/discovery/sources/airtable-source";
import type { JobPosting, MatchResult, Scorer, SkillProfile } from "@app/domain/types";
import { HeuristicScorer } from "@app/matching/heuristic-scorer";
import type { Fetcher, FetchResponse } from "@app/net/fetcher";
import { PlaywrightRenderer } from "@app/net/playwright-renderer";
import { FakeResumeAiClient } from "@app/profile/resume-ai";
import { Repository } from "@app/storage/repository";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  boardsAdd,
  boardsEdit,
  boardsList,
  boardsRemove,
  FEED_OUTAGE_GRACE_DAYS,
  listMatches,
  runProfile,
  runScan,
  runSourcing,
  trackAdd,
  trackList,
  trackRemove,
} from "./commands";

const { launch } = vi.hoisted(() => ({ launch: vi.fn() }));
vi.mock("playwright", () => ({ chromium: { launch } }));

function newRepo(): Repository {
  return new Repository(":memory:");
}

function capture(): { log: (m: string) => void; lines: string[] } {
  const lines: string[] = [];
  return { log: (m) => lines.push(m), lines };
}

const profile: SkillProfile = {
  skills: ["typescript", "react"],
  roleKeywords: ["engineer"],
  categories: [],
};

class NullRenderer implements PageRenderer {
  async render(): Promise<string> {
    return "";
  }
}

class RouteFetcher implements Fetcher {
  constructor(private readonly routes: Record<string, string>) {}
  async fetch(url: string): Promise<FetchResponse> {
    const body = this.routes[url];
    return body === undefined
      ? { statusCode: 404, finalUrl: url, bodyText: "" }
      : { statusCode: 200, finalUrl: url, bodyText: body };
  }
}

function airtableData(companies: { name: string; url: string }[]): unknown {
  return {
    data: {
      table: {
        columns: [
          { id: "c1", name: "™" },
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

function makePosting(overrides: Partial<JobPosting> & { id: string }): JobPosting {
  return {
    company: "FeedCo",
    title: "Remote Engineer",
    url: `https://example.test/${overrides.id}`,
    source: "feed",
    description: "from the shared feed",
    fetchedAt: new Date("2026-06-26T00:00:00Z"),
    ...overrides,
  };
}

/** A `DiscoverDeps` that crawls no directory and no tracked companies — used when a test only cares
 * about the feed side of `sourceFromFeedAndTracked`. */
function fakeDiscoverDeps(_opts: { postings: JobPosting[] } = { postings: [] }): DiscoverDeps {
  return {
    fetcher: new RouteFetcher({}),
    renderer: new NullRenderer(),
    sharedViewReader: new FakeSharedViewReader(airtableData([])),
    shareUrl: "https://airtable.com/appX/shrX/tblX",
    delayMs: 0,
    settings: { getSetting: () => undefined },
    sources: [],
  };
}

/** Seed `careersUrl` past the needs-attention threshold (5x `recordScanFailures`). */
function seedNeedsAttention(repo: Repository, careersUrl: string, company = "Boom"): void {
  for (let scanId = 1; scanId <= 5; scanId++) {
    repo.recordScanFailures(
      scanId,
      [{ careersUrl, company, message: "prior failure" }],
      [careersUrl],
    );
  }
}

describe("track commands", () => {
  it("adds, lists, and removes", () => {
    const repo = newRepo();
    const out = capture();
    trackAdd(repo, "https://acme.com/careers", "Acme", out.log);
    trackList(repo, out.log);
    trackRemove(repo, "https://acme.com/careers", out.log);
    trackList(repo, out.log);
    expect(out.lines[0]).toContain("Tracking Acme");
    expect(out.lines[1]).toContain("https://acme.com/careers");
    expect(out.lines[2]).toContain("Removed");
    expect(out.lines[3]).toContain("No tracked companies");
    repo.close();
  });
});

describe("boardsList", () => {
  it("prints a search link per board with the filters it applied", () => {
    const repo = newRepo();
    const out = capture();
    boardsList(repo, { keyword: "vet tech", remote: true }, out.log);
    expect(out.lines[0]).toContain('"vet tech", remote');
    const linkedin = out.lines.find((l) => l.includes("LinkedIn"));
    expect(linkedin).toContain("keyword, remote");
    expect(linkedin).toContain("linkedin.com/jobs/search/");
    const plain = capture();
    boardsList(repo, {}, plain.log);
    expect(plain.lines[0]).toContain("no keyword");
    repo.close();
  });
});

describe("the user's own boards", () => {
  it("adds, edits and removes a board, and lists it with the built-in ones", () => {
    const repo = newRepo();
    const out = capture();
    const input = { name: "Example Jobs", url: "https://jobs.example.org/search", keyword: "q" };
    const line = () => {
      const list = capture();
      boardsList(repo, { keyword: "nurse", remote: true }, list.log);
      expect(list.lines.some((l) => l.includes("LinkedIn"))).toBe(true);
      return list.lines.find((l) => l.includes("Example Jobs"));
    };
    expect(boardsAdd(repo, input, out.log)).toBe(true);
    expect(line()).toContain("https://jobs.example.org/search?q=nurse");
    expect(line()).toContain("yours");

    // Only the given fields change; the keyword parameter stays.
    expect(boardsEdit(repo, "example jobs", { remote: "remote=true" }, out.log)).toBe(true);
    expect(line()).toContain("search?q=nurse&remote=true");

    expect(boardsAdd(repo, input, out.log)).toBe(false);
    expect(out.lines.at(-1)).toContain("already have a board");
    expect(boardsEdit(repo, "Example Jobs", { url: "ftp://x.test" }, out.log)).toBe(false);
    expect(boardsEdit(repo, "LinkedIn", { name: "X" }, out.log)).toBe(false);
    expect(boardsRemove(repo, "LinkedIn", out.log)).toBe(false);
    expect(boardsRemove(repo, "user-example-jobs", out.log)).toBe(true);
    expect(line()).toBeUndefined();
    repo.close();
  });
});

describe("runProfile", () => {
  it("builds and saves a profile from resume text", async () => {
    const repo = newRepo();
    const out = capture();
    const built = await runProfile(
      { repo, readResume: async () => "Experienced with TypeScript and React." },
      "/tmp/cv.txt",
      out.log,
    );
    expect(Array.isArray(built.skills)).toBe(true);
    expect(repo.getLatestProfile()).toEqual(built);
    expect(out.lines[0]).toContain("Saved profile");
    repo.close();
  });

  it("keeps the role keywords already on the profile", async () => {
    const repo = newRepo();
    repo.saveProfile({ skills: [], roleKeywords: ["platform"], categories: [] });
    const built = await runProfile(
      { repo, readResume: async () => "TypeScript." },
      "/tmp/cv.txt",
      capture().log,
    );
    expect(built.roleKeywords).toEqual(["platform"]);
    repo.close();
  });

  it("names the empty dictionary as the cause when it finds no skills", async () => {
    const repo = newRepo();
    const out = capture();
    const built = await runProfile(
      { repo, readResume: async () => "Ran the front desk." },
      "/tmp/cv.txt",
      out.log,
    );
    expect(built.skills).toEqual([]);
    expect(out.lines.join("\n")).toContain("the skill dictionary is empty");
    repo.close();
  });

  it("warns about the resume when a seeded dictionary finds no skills", async () => {
    const repo = newRepo();
    repo.seedSkills([{ name: "typescript", category: "engineering" }]);
    const out = capture();
    await runProfile(
      { repo, readResume: async () => "Ran the front desk." },
      "/tmp/cv.txt",
      out.log,
    );
    const text = out.lines.join("\n");
    expect(text).toContain("No skills found in this resume");
    expect(text).not.toContain("dictionary is empty");
    repo.close();
  });

  it("doesn't warn when skills were found", async () => {
    const repo = newRepo();
    repo.seedSkills([{ name: "typescript", category: "engineering" }]);
    const out = capture();
    await runProfile({ repo, readResume: async () => "TypeScript." }, "/tmp/cv.txt", out.log);
    expect(out.lines.join("\n")).not.toContain("No skills found");
    repo.close();
  });

  it("adds Claude's pass when given a client and lists skills the dictionary lacks", async () => {
    const repo = newRepo();
    repo.seedSkills([{ name: "typescript", category: "engineering" }]);
    const out = capture();
    const built = await runProfile(
      {
        repo,
        readResume: async () => "Skills: TypeScript, Sequelize",
        aiClient: new FakeResumeAiClient({
          skills: [{ name: "NestJS", category: "engineering", evidence: "TypeScript" }],
          titleKeywords: [],
        }),
      },
      "/tmp/cv.md",
      out.log,
    );
    expect(built.parsedWith).toBe("ai");
    expect(out.lines.join("\n")).toContain("(keywords + Claude)");
    // NestJS's quote doesn't mention it, so it's dropped with a warning.
    expect(out.lines.join("\n")).toContain("ignored 1 skill(s)");
    expect(out.lines.join("\n")).toContain("Not in the skill dictionary: sequelize");
    repo.close();
  });
});

describe("runScan + listMatches", () => {
  it("discovers, scores, stores, and lists matches", async () => {
    const repo = newRepo();
    const out = capture();
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Senior TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "We need TypeScript and React.",
          location: { name: "Remote" },
        },
      ],
    });

    const result = await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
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
      },
      out.log,
    );

    expect(result.count).toBe(1);
    expect(out.lines[0]).toContain("Scanned and scored 1");

    const listOut = capture();
    listMatches(repo, 0, listOut.log);
    expect(listOut.lines[0]).toContain("Senior TypeScript Engineer");
    expect(listOut.lines[0]).toContain("boards.greenhouse.io/acme");
    repo.close();
  });

  it("keeps an earlier AI score when a later scan re-scores the posting", async () => {
    const repo = newRepo();
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Senior TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "We need TypeScript and React.",
          location: { name: "Remote" },
        },
      ],
    });
    const scan = () =>
      runScan(
        {
          repo,
          profile,
          scorer: new HeuristicScorer(),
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
        },
        capture().log,
      );

    await scan();
    const [first] = repo.listPostingsForScoring({ minHeuristic: 0 });
    if (!first) throw new Error("expected a scored posting");
    repo.saveMatchResult(
      first.posting.id,
      { score: 91, matchedSkills: [], missingSkills: [], rationale: "deep" },
      "llm",
    );

    await scan();
    const [after] = repo.listPostingsForScoring({ minHeuristic: 0 });
    expect(after).toMatchObject({ heuristicScore: 91, scorer: "llm" });
    repo.close();
  });

  it("scores every posting concurrently, within a bounded cap", async () => {
    const repo = newRepo();
    // A scorer that records how many calls are in flight at once.
    class ProbeScorer implements Scorer {
      inFlight = 0;
      maxInFlight = 0;
      scored: string[] = [];
      async score(_profile: SkillProfile, posting: JobPosting): Promise<MatchResult> {
        this.inFlight += 1;
        this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
        await new Promise((r) => setTimeout(r, 2));
        this.inFlight -= 1;
        this.scored.push(posting.id);
        return { score: 60, matchedSkills: [], missingSkills: [] };
      }
    }
    const scorer = new ProbeScorer();
    const jobs = Array.from({ length: 8 }, (_, i) => ({
      title: `Engineer ${i}`,
      absolute_url: `https://boards.greenhouse.io/acme/jobs/${i}`,
      content: "TypeScript and React.",
    }));

    const result = await runScan(
      {
        repo,
        profile,
        scorer,
        discoverDeps: {
          fetcher: new RouteFetcher({
            "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": JSON.stringify({
              jobs,
            }),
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
      },
      capture().log,
    );

    expect(result.count).toBe(8);
    expect(scorer.scored).toHaveLength(8); // every posting scored
    expect(repo.listScoredPostings(0)).toHaveLength(8); // and stored
    expect(scorer.maxInFlight).toBeGreaterThan(1); // actually concurrent
    expect(scorer.maxInFlight).toBeLessThanOrEqual(4); // but capped
    repo.close();
  });

  it("degrades a scorer failure to a warning instead of aborting the scan", async () => {
    const repo = newRepo();
    const out = capture();
    class ThrowingScorer implements Scorer {
      async score(): Promise<MatchResult> {
        throw new Error("LLM exploded");
      }
    }
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Senior TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "We need TypeScript and React.",
          location: { name: "Remote" },
        },
      ],
    });

    const result = await runScan(
      {
        repo,
        profile,
        scorer: new ThrowingScorer(),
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
      },
      out.log,
    );

    // Sourcing still committed even though every posting failed to score.
    expect(result.count).toBe(1);
    expect(out.lines.some((line) => line.includes("Failed to score posting"))).toBe(true);
    expect(out.lines.some((line) => line.includes("LLM exploded"))).toBe(true);
    // Also returned as one summary warning, so `scan` and the dashboard surface it (issue #141).
    expect(result.warnings).toContainEqual({
      source: "scoring",
      message: "Failed to score 1 of 1 posting(s): LLM exploded",
    });
    // Nothing got persisted for the failed posting, since saveMatchResult never ran.
    expect(repo.listScoredPostings(0)).toHaveLength(0);
    repo.close();
  });

  it("finishes with a warning when Chromium times out launching (#275)", async () => {
    launch.mockRejectedValue(new Error("browserType.launch: Timeout 30000ms exceeded."));
    const repo = newRepo();
    // An IP literal, so the renderer's SSRF guard needs no DNS lookup.
    const careersUrl = "http://93.184.215.14/careers";
    const board = JSON.stringify({
      jobs: [
        {
          title: "TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "TypeScript",
          location: { name: "Remote" },
        },
      ],
    });

    const { warnings } = await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(["typescript"]),
        discoverDeps: {
          fetcher: new RouteFetcher({
            "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": board,
          }),
          renderer: new PlaywrightRenderer(),
          sharedViewReader: new FakeSharedViewReader(
            airtableData([
              { name: "NeedsBrowser", url: careersUrl },
              { name: "Acme", url: "https://boards.greenhouse.io/acme" },
            ]),
          ),
          shareUrl: "https://airtable.com/appX/shrX/tblX",
          delayMs: 0,
          settings: { getSetting: () => undefined },
          sources: [new AirtableSource()],
        },
      },
      () => {},
    );

    expect(repo.listScoredPostings(0).map((p) => p.posting.company)).toEqual(["acme"]);
    expect(warnings).toEqual([
      {
        source: "NeedsBrowser",
        message: expect.stringContaining("browserType.launch: Timeout 30000ms exceeded."),
        careersUrl,
      },
    ]);
    repo.close();
  });

  it("returns a scan-failure-history error as a warning instead of only logging it", async () => {
    const repo = newRepo();
    repo.recordScanFailures = () => {
      throw new Error("disk full");
    };
    const result = await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
        discoverDeps: {
          fetcher: new RouteFetcher({
            "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": JSON.stringify({
              jobs: [],
            }),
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
      },
      capture().log,
    );

    expect(result.warnings).toContainEqual({
      source: "scan-history",
      message: "Failed to record scan-failure history: disk full",
    });
    repo.close();
  });

  it("reports an empty list before any scan", () => {
    const repo = newRepo();
    const out = capture();
    listMatches(repo, 0, out.log);
    expect(out.lines[0]).toContain("No matches yet");
    repo.close();
  });

  it("enriches a posting with country when the location is parseable", async () => {
    const repo = newRepo();
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Software Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/2",
          content: "TypeScript and React.",
          location: { name: "San Francisco, CA" },
        },
      ],
    });

    await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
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
      },
      capture().log,
    );

    const [match] = repo.listScoredPostings(0);
    expect(match?.posting.country).toBe("US");
    repo.close();
  });

  it("omits country when the location is unparseable", async () => {
    const repo = newRepo();
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Software Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/3",
          content: "TypeScript and React.",
          location: { name: "Remote" },
        },
      ],
    });

    await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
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
      },
      capture().log,
    );

    const [match] = repo.listScoredPostings(0);
    expect(match?.posting.country).toBeUndefined();
    repo.close();
  });

  it("does not overwrite a country a feed posting already carries", async () => {
    const repo = newRepo();
    // A feed posting that arrives with an authoritative country AND a location string that would
    // parse to a different country. The scan must keep the feed's value, not re-derive from location.
    const feedPosting: JobPosting = {
      id: "feed-1",
      company: "Acme",
      title: "Software Engineer",
      url: "https://acme.example/jobs/1",
      source: "feed",
      description: "TypeScript and React.",
      location: "Berlin, Germany",
      country: "US",
      fetchedAt: new Date(),
    };
    const feed = { fetch: async () => ({ postings: [feedPosting], warnings: [] }) };

    await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
        feed,
        discoverDeps: {
          fetcher: new RouteFetcher({}),
          renderer: new NullRenderer(),
          sharedViewReader: new FakeSharedViewReader(airtableData([])),
          shareUrl: "https://airtable.com/appX/shrX/tblX",
          delayMs: 0,
          settings: { getSetting: () => undefined },
          sources: [new AirtableSource()],
        },
      },
      capture().log,
    );

    const match = repo.listScoredPostings(0).find((s) => s.posting.id === "feed-1");
    // Feed's authoritative "US" is preserved, NOT overwritten by parseCountry("Berlin, Germany").
    expect(match?.posting.country).toBe("US");
    repo.close();
  });

  it("expires a posting via liveness re-check once it's gone from its board", async () => {
    const repo = newRepo();
    const ghUrl = "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true";
    const withJob = JSON.stringify({
      jobs: [
        {
          title: "Senior TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "TypeScript and React.",
        },
      ],
    });
    const empty = JSON.stringify({ jobs: [] });

    const deps = (companies: { name: string; url: string }[], routes: Record<string, string>) => ({
      repo,
      profile,
      scorer: new HeuristicScorer(),
      discoverDeps: {
        fetcher: new RouteFetcher(routes),
        renderer: new NullRenderer(),
        sharedViewReader: new FakeSharedViewReader(airtableData(companies)),
        shareUrl: "https://airtable.com/appX/shrX/tblX",
        delayMs: 0,
        settings: { getSetting: () => undefined },
        sources: [new AirtableSource()],
      },
    });

    // Scan 1: Acme is listed and its board has the job.
    await runScan(
      deps([{ name: "Acme", url: "https://boards.greenhouse.io/acme" }], { [ghUrl]: withJob }),
      capture().log,
    );
    expect(repo.listScoredPostings(0)).toHaveLength(1);

    // Scan 2: Acme drops from the directory (so it isn't scanned) and its board now lists nothing.
    // The unseen posting is re-checked against its board, found gone, and expired.
    const result = await runScan(deps([], { [ghUrl]: empty }), capture().log);
    expect(result.expired).toBe(1);
    expect(repo.listScoredPostings(0)).toHaveLength(0);
    expect(repo.listScoredPostings(0, { includeExpired: true })).toHaveLength(1);
    repo.close();
  });

  it("records per-company failures for later retry, and excludes known-bad companies from the retry pass", async () => {
    const repo = newRepo();
    let renderCalls = 0;
    const renderer: PageRenderer = {
      async render(url) {
        if (url === "https://boom.com/careers") {
          renderCalls += 1;
          throw new Error("render crashed");
        }
        return "";
      },
    };

    // Seed a company already at the retry-skip threshold from a prior run.
    for (let scanId = 1; scanId <= 5; scanId++) {
      repo.recordScanFailures(
        scanId,
        [{ careersUrl: "https://boom.com/careers", company: "Boom", message: "prior failure" }],
        ["https://boom.com/careers"],
      );
    }

    await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
        discoverDeps: {
          fetcher: new RouteFetcher({}),
          renderer,
          sharedViewReader: new FakeSharedViewReader(
            airtableData([{ name: "Boom", url: "https://boom.com/careers" }]),
          ),
          shareUrl: "https://airtable.com/appX/shrX/tblX",
          delayMs: 0,
          settings: { getSetting: () => undefined },
          sources: [new AirtableSource()],
        },
      },
      capture().log,
    );

    // Already known-bad (>=5 consecutive failures): attempted once (main pass), retry pass skipped.
    expect(renderCalls).toBe(1);
    // Still in the needs-attention list (this scan's failure is recorded, count keeps climbing).
    const attention = repo.listNeedsAttention(5);
    expect(attention).toHaveLength(1);
    expect(attention[0]?.consecutiveFailures).toBe(6);
    repo.close();
  });

  it("does not skip-list companies on a retry-scope scan, so a known-bad company still gets its retry pass", async () => {
    const repo = newRepo();
    let renderCalls = 0;
    const renderer: PageRenderer = {
      async render(url) {
        if (url === "https://boom.com/careers") {
          renderCalls += 1;
          throw new Error("render crashed");
        }
        return "";
      },
    };

    // Seed a company already at the retry-skip threshold from a prior run — a full scan WOULD skip
    // it in the in-run retry pass (see the sibling test above).
    for (let scanId = 1; scanId <= 5; scanId++) {
      repo.recordScanFailures(
        scanId,
        [{ careersUrl: "https://boom.com/careers", company: "Boom", message: "prior failure" }],
        ["https://boom.com/careers"],
      );
    }

    await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
        discoverDeps: {
          fetcher: new RouteFetcher({}),
          renderer,
          sharedViewReader: new FakeSharedViewReader(
            airtableData([{ name: "Boom", url: "https://boom.com/careers" }]),
          ),
          shareUrl: "https://airtable.com/appX/shrX/tblX",
          delayMs: 0,
          settings: { getSetting: () => undefined },
          sources: [new AirtableSource()],
        },
        scope: "retry",
      },
      capture().log,
    );

    // A retry-scope scan is exactly what should retry known-bad companies, so the skip-list handed
    // to discovery must be empty: main pass + retry pass = 2 attempts.
    expect(renderCalls).toBe(2);
    repo.close();
  });

  it("clears a company's failure history once it succeeds again", async () => {
    const repo = newRepo();
    repo.recordScanFailures(
      1,
      [{ careersUrl: "https://boards.greenhouse.io/acme", company: "Acme", message: "timeout" }],
      ["https://boards.greenhouse.io/acme"],
    );

    await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
        discoverDeps: {
          fetcher: new RouteFetcher({
            "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true": JSON.stringify({
              jobs: [],
            }),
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
      },
      capture().log,
    );

    expect(repo.listNeedsAttention(1)).toEqual([]);
    repo.close();
  });

  it("scopes the feed to needs-attention companyIds on a retry scan", async () => {
    const repo = newRepo();
    const wantUrl = "https://boards.lever.co/boom";
    const otherUrl = "https://boards.greenhouse.io/acme";
    const feed = new FakePostingFeed({
      postings: [
        { ...makePosting({ id: "boom1" }), companyId: makeCompanyId(wantUrl) },
        { ...makePosting({ id: "acme1" }), companyId: makeCompanyId(otherUrl) },
      ],
      warnings: [],
    });
    seedNeedsAttention(repo, wantUrl);

    const outcome = await runSourcing({
      repo,
      feed,
      discoverDeps: fakeDiscoverDeps({ postings: [] }),
      scope: "retry",
      companyIdFilter: new Set([makeCompanyId(wantUrl)]),
    });

    const ids = outcome.postings.map((p) => p.id);
    expect(ids).toContain("boom1");
    expect(ids).not.toContain("acme1");
    repo.close();
  });

  it("does not filter feed postings on a full scan", async () => {
    const repo = newRepo();
    const feed = new FakePostingFeed({
      postings: [{ ...makePosting({ id: "acme1" }), companyId: makeCompanyId("https://x/y") }],
      warnings: [],
    });

    const outcome = await runSourcing({
      repo,
      feed,
      discoverDeps: fakeDiscoverDeps({ postings: [] }),
    });

    expect(outcome.postings.map((p) => p.id)).toContain("acme1");
    repo.close();
  });

  it("does not drop a feed posting with no companyId on a full scan", async () => {
    const repo = newRepo();
    const feed = new FakePostingFeed({
      postings: [makePosting({ id: "no-company-id" })],
      warnings: [],
    });

    const outcome = await runSourcing({
      repo,
      feed,
      discoverDeps: fakeDiscoverDeps({ postings: [] }),
    });

    expect(outcome.postings.map((p) => p.id)).toContain("no-company-id");
    repo.close();
  });

  it("incremental scope skips fresh companies, records kind=incremental, and does not expire", async () => {
    const repo = newRepo();
    const freshUrl = "https://boards.greenhouse.io/fresh";
    const staleUrl = "https://boards.greenhouse.io/stale";
    const ghJobs = (slug: string) =>
      JSON.stringify({
        jobs: [
          {
            title: "Engineer",
            absolute_url: `https://boards.greenhouse.io/${slug}/jobs/1`,
            content: "TypeScript and React.",
          },
        ],
      });
    const routes = {
      "https://boards-api.greenhouse.io/v1/boards/fresh/jobs?content=true": ghJobs("fresh"),
      "https://boards-api.greenhouse.io/v1/boards/stale/jobs?content=true": ghJobs("stale"),
    };
    const discoverDepsFor = (directory: { name: string; url: string }[]): DiscoverDeps => ({
      fetcher: new RouteFetcher(routes),
      renderer: new NullRenderer(),
      sharedViewReader: new FakeSharedViewReader(airtableData(directory)),
      shareUrl: "https://airtable.com/appX/shrX/tblX",
      delayMs: 0,
      settings: { getSetting: () => undefined },
      sources: [new AirtableSource()],
    });

    // Prior full scan crawls ONLY "Fresh Co", stamping its `last_seen_at` — this is what makes it
    // fresh for the incremental pass below. "Stale Co" was never crawled, so it isn't fresh.
    await runSourcing({
      repo,
      discoverDeps: discoverDepsFor([{ name: "Fresh Co", url: freshUrl }]),
      onProgress: () => {},
    });

    // Spy on which scope opens the scan.
    const startScanKinds: (string | undefined)[] = [];
    const spyRepo = new Proxy(repo, {
      get(target, prop, receiver) {
        if (prop === "startScan") {
          return (kind?: string) => {
            startScanKinds.push(kind);
            return target.startScan(kind as never);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const result = await runSourcing({
      repo: spyRepo,
      discoverDeps: discoverDepsFor([
        { name: "Fresh Co", url: freshUrl },
        { name: "Stale Co", url: staleUrl },
      ]),
      scope: "incremental",
      freshnessHours: 24,
      onProgress: () => {},
    });

    // (a) the scan opened as incremental
    expect(startScanKinds).toEqual(["incremental"]);
    // (b) the fresh company was skipped — only the stale one was crawled
    const crawledUrls = result.companies.map((c) => c.careersUrl);
    expect(crawledUrls).not.toContain(freshUrl);
    expect(crawledUrls).toContain(staleUrl);
    // (c) skipped companies keep their postings: nothing expired
    expect(result.expired).toBe(0);
    // (d) DB-outcome check: Fresh Co's posting (saved by the earlier full scan, never re-crawled
    // here) is still present and unexpired — `listLivePostingsNotSeen` excludes expired rows and this
    // scan never marked Fresh Co "seen", so the posting only survives if it was left alone.
    const freshPostingId = makePostingId({
      source: "greenhouse",
      title: "Engineer",
      url: "https://boards.greenhouse.io/fresh/jobs/1",
    });
    const stillLive = repo
      .listLivePostingsNotSeen(result.scanId)
      .some((p) => p.id === freshPostingId);
    expect(stillLive).toBe(true);
    repo.close();
  });

  it("clears a feed-recovered company from failed_leads", async () => {
    const repo = newRepo();
    const url = "https://boards.lever.co/boom";
    seedNeedsAttention(repo, url);
    const feed = new FakePostingFeed({
      postings: [{ ...makePosting({ id: "boom1" }), companyId: makeCompanyId(url) }],
      warnings: [],
    });

    await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
        feed,
        discoverDeps: fakeDiscoverDeps({ postings: [] }),
        scope: "retry",
      },
      capture().log,
    );

    expect(repo.listNeedsAttention().map((c) => c.careersUrl)).not.toContain(url);
    repo.close();
  });
});

describe("listMatches --json", () => {
  it("prints a JSON array of match records to the log (stdout) and nothing human", async () => {
    const repo = newRepo();
    const greenhouse = JSON.stringify({
      jobs: [
        {
          title: "Senior TypeScript Engineer",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
          content: "We need TypeScript and React.",
          location: { name: "Remote" },
        },
      ],
    });

    await runScan(
      {
        repo,
        profile,
        scorer: new HeuristicScorer(),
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
      },
      capture().log,
    );

    const out = capture();
    const diagLines: string[] = [];
    listMatches(repo, 0, out.log, { json: true, diag: (m) => diagLines.push(m) });

    const parsed = JSON.parse(out.lines.join("\n"));
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed[0]).toHaveProperty("score");
    expect(out.lines.join("\n")).not.toMatch(/\[\d+m/); // no ANSI escape codes on stdout
    repo.close();
  });

  it("prints [] to stdout (not a human hint) when there are no matches in json mode", () => {
    const repo = newRepo();
    const out = capture();
    listMatches(repo, 0, out.log, { json: true, diag: () => {} });
    expect(JSON.parse(out.lines.join("\n"))).toEqual([]);
    repo.close();
  });
});

describe("runSourcing — a job-board feed that stays broken (#229)", () => {
  const A = "https://a.example.org/rss";
  const B = "https://b.example.net/rss";
  const rss = (...links: string[]) =>
    `<rss><channel><title>Board</title>${links
      .map((link) => `<item><title>Role ${link}</title><link>${link}</link></item>`)
      .join("")}</channel></rss>`;

  /** Serves the feeds in `routes` (500 for a feed set to undefined). A posting page listed in `gone`
   *  answers 404, so its liveness re-check confirms it closed; any other page throws, so its
   *  re-check is inconclusive and it stays open. */
  function feedFetcher(routes: Record<string, string | undefined>, gone: string[]): Fetcher {
    return {
      async fetch(url: string): Promise<FetchResponse> {
        if (gone.includes(url)) return { statusCode: 404, finalUrl: url, bodyText: "" };
        if (!(url in routes)) throw new Error("offline");
        const body = routes[url];
        return body === undefined
          ? { statusCode: 500, finalUrl: url, bodyText: "" }
          : { statusCode: 200, finalUrl: url, bodyText: body };
      },
    };
  }

  async function scan(
    repo: Repository,
    routes: Record<string, string | undefined>,
    gone: string[] = [],
  ) {
    const fetcher = feedFetcher(routes, gone);
    await runSourcing({
      repo,
      discoverDeps: { ...fakeDiscoverDeps(), fetcher },
      boardFeeds: Object.keys(routes).map((url) => new JobBoardFeed({ url }, fetcher)),
    });
  }

  /** Urls of every open (non-expired) posting. No posting is stamped with scan -1. */
  const openUrls = (repo: Repository) =>
    repo
      .listLivePostingsNotSeen(-1)
      .map((p) => p.url)
      .sort();

  afterEach(() => {
    vi.useRealTimers();
  });

  it("expires a role that left a healthy feed while another feed is down", async () => {
    const repo = newRepo();
    await scan(repo, {
      [A]: rss("https://a.example.org/1", "https://a.example.org/2"),
      [B]: rss("https://b.example.net/1"),
    });
    const gone = ["https://a.example.org/2", "https://b.example.net/1"];
    await scan(repo, { [A]: rss("https://a.example.org/1"), [B]: undefined }, gone);
    // a/2 left feed A and its page is gone, so it expired; B's role is held through B's outage
    // (not even re-checked, though its page would 404 too).
    expect(openUrls(repo)).toEqual(["https://a.example.org/1", "https://b.example.net/1"]);
    repo.close();
  });

  it("tells apart two feeds on the same board", async () => {
    const repo = newRepo();
    const q1 = "https://a.example.org/rss?q=1";
    const q2 = "https://a.example.org/rss?q=2";
    await scan(repo, {
      [q1]: rss("https://a.example.org/1", "https://a.example.org/2"),
      [q2]: rss("https://a.example.org/3"),
    });
    const gone = ["https://a.example.org/2", "https://a.example.org/3"];
    await scan(repo, { [q1]: rss("https://a.example.org/1"), [q2]: undefined }, gone);
    expect(openUrls(repo)).toEqual(["https://a.example.org/1", "https://a.example.org/3"]);
    repo.close();
  });

  it("still holds postings saved under the old shared source while a feed is down", async () => {
    const repo = newRepo();
    const s1 = repo.startScan();
    repo.savePosting(
      {
        ...makePosting({ id: "old-board-row", url: "https://b.example.net/1" }),
        source: "job-board-feed",
        fetchedAt: new Date(),
      },
      s1,
    );
    repo.finishScan(s1, {
      postingsSeen: 1,
      companiesSeen: 0,
      newCompanies: [],
      removedCompanies: [],
    });
    for (let i = 0; i < 3; i += 1)
      await scan(repo, { [B]: undefined }, ["https://b.example.net/1"]);
    expect(openUrls(repo)).toEqual(["https://b.example.net/1"]);
    repo.close();
  });

  it("stops holding a broken feed's roles once they are older than the grace window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date("2026-06-01T00:00:00Z");
    vi.setSystemTime(start);
    const repo = newRepo();
    await scan(repo, { [B]: rss("https://b.example.net/1") });

    const gone = ["https://b.example.net/1"];
    // Still inside the window: held, not re-checked.
    vi.setSystemTime(new Date(start.getTime() + (FEED_OUTAGE_GRACE_DAYS - 1) * 86_400_000));
    await scan(repo, { [B]: undefined }, gone);
    expect(openUrls(repo)).toEqual(["https://b.example.net/1"]);

    // Past it: the hold lapses, and the re-check finds the page gone.
    vi.setSystemTime(new Date(start.getTime() + (FEED_OUTAGE_GRACE_DAYS + 1) * 86_400_000));
    await scan(repo, { [B]: undefined }, gone);
    expect(openUrls(repo)).toEqual([]);

    // The feed comes back: its role is revived.
    await scan(repo, { [B]: rss("https://b.example.net/1") });
    expect(openUrls(repo)).toEqual(["https://b.example.net/1"]);
    repo.close();
  });
});

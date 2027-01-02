import { GreenhouseConnector } from "@app/discovery/connectors/greenhouse";
import { PoliteSites } from "@app/discovery/polite-site";
import { makePostingId } from "@app/discovery/posting-id";
import { IDENTIFYING_USER_AGENT } from "@app/discovery/robots";
import type { JobPosting } from "@app/domain/types";
import { FakeFetcher, type Fetcher, type FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { detectLiveness } from "./detect-liveness";
import { fetchLivenessSignal, fetchLivenessSignalsForBoard } from "./fetch-liveness";

const GH_ENDPOINT = "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true";

function greenhouseBody(): string {
  return JSON.stringify({
    jobs: [
      {
        title: "Senior Software Engineer",
        absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
        content: "role",
      },
    ],
  });
}

async function acmePosting(): Promise<JobPosting> {
  const fetcher = new FakeFetcher({
    [GH_ENDPOINT]: { statusCode: 200, finalUrl: GH_ENDPOINT, bodyText: greenhouseBody() },
  });
  const result = await new GreenhouseConnector().fetchPostings("acme", fetcher);
  const posting = result.ok ? result.postings[0] : undefined;
  if (!posting) {
    throw new Error("fixture did not yield a posting");
  }
  return posting;
}

describe("fetchLivenessSignal", () => {
  it("reports an ATS posting still in the feed as live", async () => {
    const posting = await acmePosting();
    const fetcher = new FakeFetcher({
      [GH_ENDPOINT]: { statusCode: 200, finalUrl: GH_ENDPOINT, bodyText: greenhouseBody() },
    });
    const signal = await fetchLivenessSignal(posting, { fetcher });
    expect(signal).toEqual({ kind: "ats-feed", feedAvailable: true, postingPresent: true });
    expect(detectLiveness(signal)).toBe("live");
  });

  it("reports an ATS posting absent from the feed as expired", async () => {
    const posting = await acmePosting();
    const emptyFeed = JSON.stringify({ jobs: [] });
    const fetcher = new FakeFetcher({
      [GH_ENDPOINT]: { statusCode: 200, finalUrl: GH_ENDPOINT, bodyText: emptyFeed },
    });
    const signal = await fetchLivenessSignal(posting, { fetcher });
    expect(signal).toEqual({ kind: "ats-feed", feedAvailable: true, postingPresent: false });
    expect(detectLiveness(signal)).toBe("expired");
  });

  it("reports a posting missing from a partial read as unknown, not expired", async () => {
    const posting = await acmePosting();
    // One job in the feed can't be read; it may be ours, so absence proves nothing.
    const partialFeed = JSON.stringify({
      jobs: [
        {
          title: "Other Role",
          absolute_url: "https://boards.greenhouse.io/acme/jobs/2",
          content: "role",
        },
        { nope: true },
      ],
    });
    const fetcher = new FakeFetcher({
      [GH_ENDPOINT]: { statusCode: 200, finalUrl: GH_ENDPOINT, bodyText: partialFeed },
    });
    const signal = await fetchLivenessSignal(posting, { fetcher });
    expect(detectLiveness(signal)).toBe("unknown");
  });

  it("reports a transient ATS feed failure as unknown, not expired", async () => {
    const posting = await acmePosting();
    // Board API 503s on the re-check: the feed is unavailable, not proof of removal.
    const fetcher = new FakeFetcher({
      [GH_ENDPOINT]: { statusCode: 503, finalUrl: GH_ENDPOINT, bodyText: "" },
    });
    const signal = await fetchLivenessSignal(posting, { fetcher });
    expect(signal).toEqual({ kind: "ats-feed", feedAvailable: false, postingPresent: false });
    expect(detectLiveness(signal)).toBe("unknown");
  });

  it("reports a browser posting returning 404 as expired", async () => {
    const posting: JobPosting = {
      id: "abc123",
      company: "Acme",
      title: "Designer",
      url: "https://acme.com/careers/designer",
      source: "browser",
      description: "",
      fetchedAt: new Date(),
    };
    const fetcher = new FakeFetcher({}); // unknown url → 404
    const signal = await fetchLivenessSignal(posting, { fetcher });
    expect(signal.kind).toBe("http");
    expect(detectLiveness(signal)).toBe("expired");
  });

  it("re-checks a Workday job page with the crawl's browser user agent", async () => {
    const posting: JobPosting = {
      id: "wd1",
      company: "acme",
      title: "Designer",
      url: "https://acme.wd5.myworkdayjobs.com/Careers/job/Remote/Designer_R-1",
      source: "workday",
      description: "",
      fetchedAt: new Date(),
    };
    const agents: (string | undefined)[] = [];
    const fetcher: Fetcher = {
      fetch: async (url, init) => {
        agents.push(init?.headers?.["user-agent"]);
        return { statusCode: 200, finalUrl: url, bodyText: "" };
      },
    };
    await fetchLivenessSignal(posting, { fetcher });
    expect(agents).toEqual([expect.stringContaining("Mozilla/5.0")]);
  });

  it("treats a re-fetch that throws as unknown rather than crashing", async () => {
    const posting: JobPosting = {
      id: "def456",
      company: "Acme",
      title: "Designer",
      url: "https://acme.com/careers/designer",
      source: "browser",
      description: "",
      fetchedAt: new Date(),
    };
    const throwingFetcher = {
      fetch: () => Promise.reject(new Error("network down")),
    };
    const signal = await fetchLivenessSignal(posting, { fetcher: throwingFetcher });
    expect(signal).toEqual({
      kind: "http",
      statusCode: 0,
      finalUrl: posting.url,
      originalUrl: posting.url,
      bodyText: "",
    });
    expect(detectLiveness(signal)).toBe("unknown");
  });
});

/** Wraps a fetcher to record how many times each URL was requested. */
class CountingFetcher implements Fetcher {
  readonly counts = new Map<string, number>();
  constructor(private readonly inner: Fetcher) {}
  fetch(url: string, options?: Parameters<Fetcher["fetch"]>[1]): Promise<FetchResponse> {
    this.counts.set(url, (this.counts.get(url) ?? 0) + 1);
    return this.inner.fetch(url, options);
  }
}

describe("fetchLivenessSignalsForBoard", () => {
  it("fetches an ATS board feed once for many postings and dedupes presence per posting", async () => {
    const present = await acmePosting();
    const gone: JobPosting = { ...present, id: "stale-id" };
    const fetcher = new CountingFetcher(
      new FakeFetcher({
        [GH_ENDPOINT]: { statusCode: 200, finalUrl: GH_ENDPOINT, bodyText: greenhouseBody() },
      }),
    );

    const signals = await fetchLivenessSignalsForBoard(present.source, "acme", [present, gone], {
      fetcher,
    });

    expect(fetcher.counts.get(GH_ENDPOINT)).toBe(1);
    expect(detectLiveness(signals.get(present.id) ?? unreachable())).toBe("live");
    expect(detectLiveness(signals.get(gone.id) ?? unreachable())).toBe("expired");
  });

  it("keeps present postings live but missing ones unknown when the board read is partial", async () => {
    const present = await acmePosting();
    const missing: JobPosting = { ...present, id: "missing-id" };
    const partialFeed = JSON.stringify({
      jobs: [JSON.parse(greenhouseBody()).jobs[0], { nope: true }],
    });
    const fetcher = new FakeFetcher({
      [GH_ENDPOINT]: { statusCode: 200, finalUrl: GH_ENDPOINT, bodyText: partialFeed },
    });

    const signals = await fetchLivenessSignalsForBoard(present.source, "acme", [present, missing], {
      fetcher,
    });

    expect(detectLiveness(signals.get(present.id) ?? unreachable())).toBe("live");
    expect(detectLiveness(signals.get(missing.id) ?? unreachable())).toBe("unknown");
  });

  it("marks every posting unknown when the shared feed is unavailable", async () => {
    const posting = await acmePosting();
    const other: JobPosting = { ...posting, id: "second-id" };
    const fetcher = new FakeFetcher({
      [GH_ENDPOINT]: { statusCode: 503, finalUrl: GH_ENDPOINT, bodyText: "" },
    });

    const signals = await fetchLivenessSignalsForBoard(posting.source, "acme", [posting, other], {
      fetcher,
    });

    for (const signal of signals.values()) {
      expect(signal).toEqual({ kind: "ats-feed", feedAvailable: false, postingPresent: false });
      expect(detectLiveness(signal)).toBe("unknown");
    }
  });

  it("reads an absent posting as unknown, not expired, when the board read was cut short", async () => {
    // Rippling's list fails on page 2: the read is partial, so only listed postings are confirmed.
    const LIST = (page: number) =>
      `https://api.rippling.com/platform/api/ats/v2/board/acme/jobs?page=${page}&pageSize=1000&groupJobsByLocation=true`;
    const job = { id: "j1", name: "Engineer", url: "https://ats.rippling.com/acme/jobs/j1" };
    const fetcher = new FakeFetcher({
      [LIST(0)]: {
        statusCode: 200,
        finalUrl: LIST(0),
        bodyText: JSON.stringify({ items: [job], totalPages: 2 }),
      },
    });
    const listed: JobPosting = {
      id: makePostingId({ source: "greenhouse", title: "Engineer", url: job.url }),
      company: "acme",
      title: "Engineer",
      url: job.url,
      source: "rippling",
      description: "",
      fetchedAt: new Date(0),
    };
    const missing: JobPosting = { ...listed, id: "missing", url: "https://ats.rippling.com/x" };
    const signals = await fetchLivenessSignalsForBoard("rippling", "acme", [listed, missing], {
      fetcher,
    });
    const status = (id: string) => {
      const signal = signals.get(id);
      return signal ? detectLiveness(signal) : undefined;
    };
    expect(status(listed.id)).toBe("live");
    expect(status("missing")).toBe("unknown");
  });

  it("falls back to a per-posting HTTP re-check for sources without a board connector", async () => {
    const live: JobPosting = {
      id: "live-url",
      company: "Acme",
      title: "Designer",
      url: "https://acme.com/careers/live",
      source: "browser",
      description: "",
      fetchedAt: new Date(),
    };
    const gone: JobPosting = { ...live, id: "gone-url", url: "https://acme.com/careers/gone" };
    const fetcher = new FakeFetcher({
      [live.url]: { statusCode: 200, finalUrl: live.url, bodyText: "Designer role" },
      // gone.url is unrouted → 404 → expired
    });

    const signals = await fetchLivenessSignalsForBoard("browser", "Acme", [live, gone], {
      fetcher,
    });

    expect(detectLiveness(signals.get(live.id) ?? unreachable())).toBe("live");
    expect(detectLiveness(signals.get(gone.id) ?? unreachable())).toBe("expired");
  });
});

function unreachable(): never {
  throw new Error("expected a signal for every posting id");
}

describe("re-check connector lookup", () => {
  it("treats an inherited object key as a source with no board", async () => {
    const posting = {
      id: "p2",
      company: "acme",
      title: "Engineer",
      url: "https://acme.example/jobs/2",
      source: "constructor",
      description: "",
      fetchedAt: new Date(),
    };
    const fetcher = new FakeFetcher({
      "https://acme.example/jobs/2": {
        statusCode: 200,
        finalUrl: "https://acme.example/jobs/2",
        bodyText: "<html>Apply</html>",
      },
    });
    const signal = await fetchLivenessSignal(posting, { fetcher });
    expect(signal.kind).toBe("http");
  });
});

describe("re-checks of postings read through a sitemap", () => {
  const ORIGIN = "https://acme.example";
  const ROBOTS = `${ORIGIN}/robots.txt`;
  const posting = (id: string, source = "sitemap"): JobPosting => ({
    id,
    company: "Acme",
    title: "Engineer",
    url: `${ORIGIN}/careers/${id}`,
    source,
    description: "",
    fetchedAt: new Date(),
  });

  async function recheck(
    routes: Record<string, { status?: number; body?: string }>,
    postings: JobPosting[],
  ) {
    const calls: { url: string; at: number; agent: string | undefined }[] = [];
    let clockMs = 0;
    const fetcher: Fetcher = {
      fetch: async (url, init) => {
        calls.push({ url, at: clockMs, agent: init?.headers?.["user-agent"] });
        const route = routes[url] ?? { status: 404 };
        return { statusCode: route.status ?? 200, finalUrl: url, bodyText: route.body ?? "" };
      },
    };
    const politeSites = new PoliteSites(fetcher, {
      sleep: async (ms) => {
        clockMs += ms;
      },
      clock: () => clockMs,
    });
    const run = async () => {
      const signals = await fetchLivenessSignalsForBoard(
        postings[0]?.source ?? "",
        "Acme",
        postings,
        { fetcher, politeSites },
      );
      return postings.map((p) => detectLiveness(signals.get(p.id) ?? unreachable()));
    };
    return { calls, politeSites, run };
  }

  it("reads robots.txt first, identifies itself and spaces its requests", async () => {
    const { calls, run } = await recheck({ [`${ORIGIN}/careers/open`]: { body: "Engineer" } }, [
      posting("open"),
      posting("gone"),
    ]);
    expect(await run()).toEqual(["live", "expired"]);
    expect(calls[0]?.url).toBe(ROBOTS);
    expect(calls.map((c) => c.at)).toEqual([0, 1_000, 2_000]);
    expect(new Set(calls.map((c) => c.agent))).toEqual(new Set([IDENTIFYING_USER_AGENT]));
  });

  it("takes a 404 as gone even when the not-found page loads a captcha", async () => {
    const { run } = await recheck(
      { [`${ORIGIN}/careers/gone`]: { status: 404, body: '<script src="/recaptcha.js">' } },
      [posting("gone")],
    );
    expect(await run()).toEqual(["expired"]);
  });

  it("is inconclusive when robots.txt disallows, refuses or fails", async () => {
    for (const robots of [
      { body: "User-agent: *\nDisallow: /careers" },
      { status: 403 },
      { status: 429 },
      { status: 500 },
    ]) {
      const { calls, run } = await recheck({ [ROBOTS]: robots }, [posting("gone")]);
      expect(await run()).toEqual(["unknown"]);
      expect(calls.map((c) => c.url)).toEqual([ROBOTS]);
    }
  });

  it.each([401, 403, 429, 503])("stops at a %i, whatever the page says", async (status) => {
    const blocked = { status, body: "This position has been filled." };
    const { calls, run } = await recheck(
      { [`${ORIGIN}/careers/a`]: blocked, [`${ORIGIN}/careers/b`]: blocked },
      [posting("a"), posting("b")],
    );
    expect(await run()).toEqual(["unknown", "unknown"]);
    // robots.txt and the first job page: the block ends the rest.
    expect(calls).toHaveLength(2);
  });

  it("leaves what a long Crawl-delay has no room for to later scans", async () => {
    const { calls, run } = await recheck({ [ROBOTS]: { body: "User-agent: *\nCrawl-delay: 90" } }, [
      posting("a"),
      posting("b"),
      posting("c"),
    ]);
    expect((await run()).sort()).toEqual(["expired", "expired", "unknown"]);
    expect(calls).toHaveLength(3);
  });

  it("doesn't re-check a rendered page's posting on a site the scan was told not to read", async () => {
    const { calls, politeSites, run } = await recheck({}, [posting("gone", "browser")]);
    politeSites.at(new URL(ORIGIN)).stop(429);
    expect(await run()).toEqual(["unknown"]);
    expect(calls).toEqual([]);
  });
});

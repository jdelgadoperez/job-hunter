import type { Fetcher, FetchInit, FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { PAGE_HEADERS, readCareersPage } from "./careers-page";
import { PoliteSites } from "./polite-site";
import { IDENTIFYING_USER_AGENT } from "./robots";

const ORIGIN = "https://acme.example";
const CAREERS = new URL(`${ORIGIN}/careers`);
const ROBOTS = `${ORIGIN}/robots.txt`;

type Route = { status?: number; body?: string; finalUrl?: string } | "down";

function setup(routes: Record<string, Route>) {
  const calls: { url: string; at: number; agent: string | undefined }[] = [];
  let clockMs = 0;
  const fetcher: Fetcher = {
    async fetch(url: string, init?: FetchInit): Promise<FetchResponse> {
      calls.push({ url, at: clockMs, agent: init?.headers?.["user-agent"] });
      const route = routes[url] ?? { status: 404 };
      if (route === "down") throw new Error("connection reset");
      return {
        statusCode: route.status ?? 200,
        finalUrl: route.finalUrl ?? url,
        bodyText: route.body ?? "",
      };
    },
  };
  const sites = new PoliteSites(fetcher, {
    sleep: async (ms) => {
      clockMs += ms;
    },
    clock: () => clockMs,
  });
  return { sites, calls };
}

describe("PoliteSite.pageRefusal", () => {
  const cases: [string, Route, string | undefined][] = [
    ["no robots.txt", { status: 404 }, undefined],
    ["rules that allow it", { body: "User-agent: *\nDisallow: /private" }, undefined],
    [
      "rules that disallow it",
      { body: "User-agent: *\nDisallow: /careers" },
      "robots.txt disallows the careers page; not read",
    ],
    [
      "rules that name a captcha path",
      { body: "User-agent: *\nDisallow: /captcha/\nDisallow: /careers" },
      "robots.txt disallows the careers page; not read",
    ],
    ["a robots.txt behind a 401", { status: 401 }, undefined],
    ["a robots.txt behind a 403", { status: 403, body: "Just a moment..." }, undefined],
    ["a challenge served as robots.txt", { body: "<title>Just a moment...</title>" }, undefined],
    ["a throttled robots.txt", { status: 429 }, "robots.txt answered 429; site not read"],
    ["a 503 robots.txt", { status: 503 }, "robots.txt answered 503; site not read"],
    [
      "a failing robots.txt",
      { status: 500, body: '<script src="/recaptcha.js">' },
      "robots.txt unreachable (unexpected status 500); site not read",
    ],
    [
      "an unreachable robots.txt",
      "down",
      "robots.txt unreachable (connection reset); site not read",
    ],
  ];
  it.each(cases)("with %s", async (_name, robots, expected) => {
    const { sites } = setup({ [ROBOTS]: robots });
    expect((await sites.at(CAREERS).pageRefusal(CAREERS))?.reason).toBe(expected);
  });

  it("follows a robots.txt redirect to another host", async () => {
    const { sites } = setup({
      [ROBOTS]: {
        finalUrl: "https://www.acme.example/robots.txt",
        body: "User-agent: *\nDisallow: /careers",
      },
    });
    expect((await sites.at(CAREERS).pageRefusal(CAREERS))?.reason).toMatch("disallows");
  });
});

describe("PoliteSites", () => {
  it("reads robots.txt once and spaces every request to the site, however many callers", async () => {
    const { sites, calls } = setup({ [ROBOTS]: { body: "User-agent: *\nCrawl-delay: 2" } });
    const site = sites.at(CAREERS);
    await Promise.all([site.pageRefusal(CAREERS), site.pageRefusal(CAREERS)]);
    await Promise.all([
      readCareersPage(CAREERS.href, site.spaced()),
      sites.at(new URL(`${ORIGIN}/careers/1`)).request(`${ORIGIN}/careers/1`),
    ]);
    expect(calls).toEqual([
      { url: ROBOTS, at: 0, agent: IDENTIFYING_USER_AGENT },
      { url: CAREERS.href, at: 2_000, agent: PAGE_HEADERS["user-agent"] },
      { url: `${ORIGIN}/careers/1`, at: 4_000, agent: IDENTIFYING_USER_AGENT },
    ]);
  });

  it("never waits longer than the per-site span for the careers page", async () => {
    const { sites, calls } = setup({ [ROBOTS]: { body: "User-agent: *\nCrawl-delay: 86400" } });
    const site = sites.at(CAREERS);
    await site.pageRefusal(CAREERS);
    await readCareersPage(CAREERS.href, site.spaced());
    expect(calls[1]?.at).toBe(180_000);
    // The readers get no requests at all.
    expect(site.requestsPerSpan).toBe(0);
  });

  it("drops a careers-page GET still waiting its turn when the site asks to back off", async () => {
    const { sites, calls } = setup({ [`${ORIGIN}/careers/1`]: { status: 429 } });
    const site = sites.at(CAREERS);
    const [, answer] = await Promise.all([
      site.request(`${ORIGIN}/careers/1`),
      readCareersPage(CAREERS.href, site.spaced()),
    ]);
    expect(answer).toEqual({ finalUrl: CAREERS.href });
    expect(calls).toHaveLength(1);
  });

  it("stops plain-HTTP requests at any block, and the careers page only at a 429 or 503", async () => {
    for (const [status, refusal] of [
      [403, undefined],
      [429, "site answered 429; not read"],
      [503, "site answered 503; not read"],
    ] as const) {
      const { sites, calls } = setup({ [`${ORIGIN}/careers/1`]: { status } });
      const site = sites.at(CAREERS);
      expect(await site.request(`${ORIGIN}/careers/1`)).toEqual({ kind: "skipped" });
      expect(await site.request(`${ORIGIN}/careers/2`)).toEqual({ kind: "skipped" });
      expect(calls).toHaveLength(1);
      expect((await site.pageRefusal(CAREERS))?.reason).toBe(refusal);
    }
  });
});

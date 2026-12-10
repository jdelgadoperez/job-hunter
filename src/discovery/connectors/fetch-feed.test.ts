import type { Fetcher, FetchResponse } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fetchFeed, fetchWithRetry, formatIssuePath } from "./fetch-feed";

const URL = "https://ats.example/feed";
const Schema = z.object({ jobs: z.array(z.object({ title: z.string() })) });

/** A fetcher that serves `responses` in order (the last one repeats) and counts calls. */
function scripted(responses: Partial<FetchResponse>[]): Fetcher & { calls: number } {
  const fetcher = {
    calls: 0,
    fetch: async (url: string): Promise<FetchResponse> => {
      const res = responses[Math.min(fetcher.calls, responses.length - 1)];
      fetcher.calls += 1;
      return { statusCode: 200, finalUrl: url, bodyText: "", ...res };
    },
  };
  return fetcher;
}

const OK = { statusCode: 200, bodyText: '{"jobs":[{"title":"Engineer"}]}' };
const THROTTLED = { statusCode: 429 };

describe("fetchFeed", () => {
  it("retries a 429 with backoff and succeeds once the host lets up", async () => {
    const waits: number[] = [];
    const fetcher = scripted([THROTTLED, THROTTLED, OK]);
    const result = await fetchFeed(fetcher, URL, Schema, undefined, {
      delaysMs: [10, 20, 30],
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(result).toEqual({ ok: true, data: { jobs: [{ title: "Engineer" }] } });
    expect(fetcher.calls).toBe(3);
    expect(waits).toEqual([10, 20]);
  });

  it("gives up with the 429 warning once the retries are spent", async () => {
    const fetcher = scripted([THROTTLED]);
    const result = await fetchFeed(fetcher, URL, Schema, undefined, {
      delaysMs: [1, 1],
      sleep: async () => {},
    });
    expect(result).toEqual({ ok: false, warning: "unexpected status 429" });
    expect(fetcher.calls).toBe(3);
  });

  it("stops retrying once giveUp says the scan's deadline has passed", async () => {
    const neverSleep = async () => {
      throw new Error("should not sleep past the deadline");
    };
    const throttled = scripted([THROTTLED]);
    const result = await fetchFeed(throttled, URL, Schema, undefined, {
      sleep: neverSleep,
      giveUp: () => true,
    });
    expect(result).toEqual({ ok: false, warning: "unexpected status 429" });
    expect(throttled.calls).toBe(1);

    let calls = 0;
    const dropping: Fetcher = {
      fetch: async () => {
        calls += 1;
        throw new Error("socket hang up");
      },
    };
    const dropped = await fetchWithRetry(dropping, URL, undefined, {
      networkErrors: true,
      sleep: neverSleep,
      giveUp: () => true,
    });
    expect(dropped).toEqual({ ok: false, warning: "request failed: socket hang up" });
    expect(calls).toBe(1);
  });

  it("does not retry other failures", async () => {
    const fetcher = scripted([{ statusCode: 404 }]);
    const result = await fetchFeed(fetcher, URL, Schema, undefined, {
      sleep: async () => {
        throw new Error("should not sleep");
      },
    });
    expect(result).toEqual({ ok: false, warning: "unexpected status 404" });
    expect(fetcher.calls).toBe(1);
  });

  it("names the failing field in a schema warning", async () => {
    const fetcher = scripted([{ bodyText: '{"jobs":[{"title":"ok"},{"title":null}]}' }]);
    expect(await fetchFeed(fetcher, URL, Schema)).toEqual({
      ok: false,
      warning: "response failed schema validation at jobs[1].title",
    });
  });
});

describe("formatIssuePath", () => {
  it("renders keys and indexes", () => {
    expect(formatIssuePath(["jobs", 3, "workplaceType"])).toBe("jobs[3].workplaceType");
    expect(formatIssuePath([0, "id"])).toBe("[0].id");
    expect(formatIssuePath([])).toBe("");
  });
});

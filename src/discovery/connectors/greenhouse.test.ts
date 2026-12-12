import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { FakeFetcher } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { makePostingId } from "../posting-id";
import { GreenhouseConnector } from "./greenhouse";

const ENDPOINT = "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true";

async function fixtureBody(): Promise<string> {
  const path = fileURLToPath(new URL("./__fixtures__/greenhouse.json", import.meta.url));
  return readFile(path, "utf8");
}

describe("GreenhouseConnector", () => {
  it("maps a feed into normalized postings", async () => {
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: await fixtureBody() },
    });

    const result = await new GreenhouseConnector().fetchPostings("acme", fetcher);
    if (!result.ok) {
      throw new Error("expected ok result");
    }
    expect(result.postings).toHaveLength(2);
    const [first] = result.postings;
    expect(first?.source).toBe("greenhouse");
    expect(first?.company).toBe("acme");
    expect(first?.title).toBe("Senior Software Engineer");
    expect(first?.url).toBe("https://boards.greenhouse.io/acme/jobs/5612345");
    expect(first?.location).toBe("Remote - US");
    expect(first?.description).toContain("TypeScript");
    expect(first?.id).toBe(
      makePostingId({ source: "greenhouse", title: first?.title ?? "", url: first?.url ?? "" }),
    );
    expect(first?.fetchedAt).toBeInstanceOf(Date);
    // Greenhouse has no structured remote field — remote must always be undefined.
    expect(first?.remote).toBeUndefined();
  });

  it("fails (not empty) for a malformed feed", async () => {
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: '{"jobs":[{"nope":true}]}' },
    });
    expect(await new GreenhouseConnector().fetchPostings("acme", fetcher)).toEqual({
      ok: false,
      warning: "none of the 1 job(s) in the response could be read (first at [0].title)",
    });
  });

  it("fails for a non-200 status", async () => {
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 500, finalUrl: ENDPOINT, bodyText: "" },
    });
    const result = await new GreenhouseConnector().fetchPostings("acme", fetcher);
    expect(result.ok).toBe(false);
  });
});

describe("GreenhouseConnector — tolerant parsing", () => {
  const job = (over: Record<string, unknown>) => ({
    id: 1,
    title: "Engineer",
    absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
    content: "&lt;p&gt;Build things&lt;/p&gt;",
    location: { name: "Remote" },
    ...over,
  });

  it("accepts null content/location and reads first_published as postedAt", async () => {
    const feed = {
      jobs: [job({ content: null, location: null, first_published: "2026-11-02T10:00:00-05:00" })],
    };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: JSON.stringify(feed) },
    });
    const result = await new GreenhouseConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error(`expected ok, got: ${result.warning}`);
    expect(result.postings[0]?.description).toBe("");
    expect(result.postings[0]?.location).toBeUndefined();
    expect(result.postings[0]?.postedAt?.toISOString()).toBe("2026-11-02T15:00:00.000Z");
    expect(result.partial).toBeUndefined();
  });

  it("skips an unreadable job and marks the read partial instead of failing the board", async () => {
    const feed = { jobs: [job({}), { nope: true }] };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: JSON.stringify(feed) },
    });
    const result = await new GreenhouseConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error(`expected ok, got: ${result.warning}`);
    expect(result.postings.map((p) => p.title)).toEqual(["Engineer"]);
    expect(result.partial).toBe("1 job(s) couldn't be read (first at [1].title)");
  });

  it("leaves postedAt unset for a missing or unparseable date", async () => {
    const feed = { jobs: [job({ first_published: "not a date" })] };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: JSON.stringify(feed) },
    });
    const result = await new GreenhouseConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error(`expected ok, got: ${result.warning}`);
    expect(result.postings[0]?.postedAt).toBeUndefined();
  });
});

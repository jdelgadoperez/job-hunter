import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { FakeFetcher } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { makePostingId } from "../posting-id";
import { AshbyConnector } from "./ashby";

const ENDPOINT = "https://api.ashbyhq.com/posting-api/job-board/acme";

async function fixtureBody(): Promise<string> {
  const path = fileURLToPath(new URL("./__fixtures__/ashby.json", import.meta.url));
  return readFile(path, "utf8");
}

describe("AshbyConnector", () => {
  it("maps a feed into normalized postings", async () => {
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: await fixtureBody() },
    });

    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    if (!result.ok) {
      throw new Error("expected ok result");
    }
    expect(result.postings).toHaveLength(3);
    const [first] = result.postings;
    expect(first?.source).toBe("ashby");
    expect(first?.company).toBe("acme");
    expect(first?.title).toBe("Staff Frontend Engineer");
    expect(first?.url).toBe("https://jobs.ashbyhq.com/acme/c2b8e1d3-aaaa-4b3c-8d4e-000000000001");
    expect(first?.location).toBe("Remote - Worldwide");
    expect(first?.description).toContain("React");
    expect(first?.id).toBe(
      makePostingId({ company: "acme", title: first?.title ?? "", url: first?.url ?? "" }),
    );
    expect(first?.fetchedAt).toBeInstanceOf(Date);
    const hybrid = result.postings.find((p) => p.title === "Data Analyst");
    expect(hybrid?.remote).toBe(false);
  });

  it("fails (not empty) for a malformed feed", async () => {
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: '{"jobs":{"nope":true}}' },
    });
    expect(await new AshbyConnector().fetchPostings("acme", fetcher)).toEqual({
      ok: false,
      warning: "response failed schema validation at jobs",
    });
  });

  it("accepts null optional fields and skips a malformed job instead of the whole board", async () => {
    const body = JSON.stringify({
      jobs: [
        {
          title: "Engineer",
          jobUrl: "https://jobs.ashbyhq.com/acme/1",
          descriptionPlain: null,
          location: null,
          isRemote: null,
          workplaceType: null,
        },
        { nope: true },
        { title: "Designer", jobUrl: "https://jobs.ashbyhq.com/acme/2", workplaceType: "Remote" },
      ],
    });
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: body },
    });
    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error(result.warning);
    expect(result.postings.map((p) => p.title)).toEqual(["Engineer", "Designer"]);
    const [engineer, designer] = result.postings;
    expect(engineer?.description).toBe("");
    expect(engineer && "location" in engineer).toBe(false);
    expect(engineer && "remote" in engineer).toBe(false);
    expect(designer?.remote).toBe(true);
    expect(result.partial).toBe("1 job(s) couldn't be read (first at [1].title)");
  });

  it("fails for a non-200 status", async () => {
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 503, finalUrl: ENDPOINT, bodyText: "" },
    });
    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    expect(result.ok).toBe(false);
  });
});

describe("AshbyConnector — remote field", () => {
  it("passes isRemote=true through to posting.remote", async () => {
    const feed = {
      jobs: [
        {
          id: "ar1",
          title: "Remote Engineer",
          jobUrl: "https://jobs.ashbyhq.com/acme/ar1",
          descriptionPlain: "desc",
          location: "Remote",
          isRemote: true,
        },
      ],
    };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: {
        statusCode: 200,
        finalUrl: ENDPOINT,
        bodyText: JSON.stringify(feed),
      },
    });
    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBe(true);
  });

  it("passes isRemote=false through to posting.remote", async () => {
    const feed = {
      jobs: [
        {
          id: "ao1",
          title: "On-site Engineer",
          jobUrl: "https://jobs.ashbyhq.com/acme/ao1",
          descriptionPlain: "desc",
          location: "London, UK",
          isRemote: false,
        },
      ],
    };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: {
        statusCode: 200,
        finalUrl: ENDPOINT,
        bodyText: JSON.stringify(feed),
      },
    });
    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBe(false);
  });

  it("leaves remote undefined when isRemote is absent", async () => {
    const feed = {
      jobs: [
        {
          id: "an1",
          title: "Unknown",
          jobUrl: "https://jobs.ashbyhq.com/acme/an1",
          descriptionPlain: "desc",
          location: "Berlin, Germany",
        },
      ],
    };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: {
        statusCode: 200,
        finalUrl: ENDPOINT,
        bodyText: JSON.stringify(feed),
      },
    });
    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBeUndefined();
  });

  it("maps workplaceType Hybrid to remote=false even when isRemote=true", async () => {
    const feed = {
      jobs: [
        {
          id: "ah1",
          title: "Hybrid Engineer",
          jobUrl: "https://jobs.ashbyhq.com/acme/ah1",
          descriptionPlain: "desc",
          location: "Austin, TX (Hybrid)",
          isRemote: true,
          workplaceType: "Hybrid",
        },
      ],
    };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: JSON.stringify(feed) },
    });
    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBe(false);
  });

  it("maps workplaceType Remote to remote=true", async () => {
    const feed = {
      jobs: [
        {
          id: "ar2",
          title: "Remote Engineer",
          jobUrl: "https://jobs.ashbyhq.com/acme/ar2",
          descriptionPlain: "desc",
          location: "Remote",
          isRemote: true,
          workplaceType: "Remote",
        },
      ],
    };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: JSON.stringify(feed) },
    });
    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBe(true);
  });

  it("maps workplaceType OnSite to remote=false", async () => {
    const feed = {
      jobs: [
        {
          id: "ao2",
          title: "Onsite Engineer",
          jobUrl: "https://jobs.ashbyhq.com/acme/ao2",
          descriptionPlain: "desc",
          location: "Austin, TX (On-site)",
          isRemote: false,
          workplaceType: "OnSite",
        },
      ],
    };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: JSON.stringify(feed) },
    });
    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBe(false);
  });
});

describe("AshbyConnector — posted date", () => {
  it("reads publishedAt as postedAt", async () => {
    const feed = {
      jobs: [
        {
          title: "Engineer",
          jobUrl: "https://jobs.ashbyhq.com/acme/1",
          publishedAt: "2026-10-20T12:00:00.000+00:00",
        },
      ],
    };
    const fetcher = new FakeFetcher({
      [ENDPOINT]: { statusCode: 200, finalUrl: ENDPOINT, bodyText: JSON.stringify(feed) },
    });
    const result = await new AshbyConnector().fetchPostings("acme", fetcher);
    if (!result.ok) throw new Error(`expected ok, got: ${result.warning}`);
    expect(result.postings[0]?.postedAt?.toISOString()).toBe("2026-10-20T12:00:00.000Z");
  });
});

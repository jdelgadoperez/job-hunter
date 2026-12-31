import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { FakeFetcher } from "@app/net/fetcher";
import { describe, expect, it } from "vitest";
import { makePostingId } from "../posting-id";
import { RipplingConnector } from "./rippling";

const SLUG = "just-appraised-jobs";
const listUrl = (page: number) =>
  `https://api.rippling.com/platform/api/ats/v2/board/${SLUG}/jobs?page=${page}&pageSize=1000&groupJobsByLocation=true`;
const LIST = listUrl(0);

async function fixture(name: string): Promise<string> {
  const path = fileURLToPath(new URL(`./__fixtures__/${name}`, import.meta.url));
  return readFile(path, "utf8");
}

/** Expected values are read from the same fixtures the connector parses, never hand-copied. */
async function fixtureJson(name: string): Promise<Record<string, unknown>> {
  return JSON.parse(await fixture(name));
}

describe("RipplingConnector", () => {
  it("maps the list feed and pulls each posting's full description from its detail endpoint", async () => {
    const listBody = await fixture("rippling-list.json");
    const detailBody = await fixture("rippling-detail.json");
    const list = await fixtureJson("rippling-list.json");
    const detail = await fixtureJson("rippling-detail.json");

    const items = list.items as { id: string; name: string; url: string }[];
    const firstItem = items[0];
    const secondItem = items[1];
    if (!firstItem || !secondItem) throw new Error("fixture must have at least two items");
    const detailUrl = (id: string) =>
      `https://api.rippling.com/platform/api/ats/v1/board/${SLUG}/jobs/${id}`;

    const fetcher = new FakeFetcher({
      [LIST]: { statusCode: 200, finalUrl: LIST, bodyText: listBody },
      // First job has a detail page; the second's is missing (404) to exercise the fallback.
      [detailUrl(firstItem.id)]: {
        statusCode: 200,
        finalUrl: detailUrl(firstItem.id),
        bodyText: detailBody,
      },
    });

    const result = await new RipplingConnector().fetchPostings(SLUG, fetcher);
    if (!result.ok) throw new Error(`expected ok, got: ${result.warning}`);

    expect(result.postings).toHaveLength(items.length);
    const [first, second] = result.postings;
    expect(first?.source).toBe("rippling");
    expect(first?.company).toBe(SLUG);
    expect(first?.title).toBe(firstItem.name);
    expect(first?.url).toBe(firstItem.url);
    expect(first?.location).toBe("Remote (United States)");
    // Description comes from the detail endpoint's `description.role`.
    const role = (detail.description as { role: string }).role;
    expect(first?.description).toBe(role.trim());
    expect(first?.id).toBe(
      makePostingId({ source: "rippling", title: firstItem.name, url: firstItem.url }),
    );
    expect(first?.fetchedAt).toBeInstanceOf(Date);
    // The second job's detail 404s, so it falls back to a title + location description.
    expect(second?.description).toBe(`${secondItem.name} — Remote (United States)`);
    expect(second?.descriptionUnread).toBe(true);
    expect(first).not.toHaveProperty("descriptionUnread");
  });

  it("pages through multiple list pages and handles a job with no locations", async () => {
    const job = (id: string, name: string, locations: { name: string }[]) => ({
      id,
      name,
      url: `https://ats.rippling.com/${SLUG}/jobs/${id}`,
      locations,
    });

    const page0 = JSON.stringify({
      items: [job("a", "Engineer", [{ name: "Remote" }])],
      totalPages: 2,
    });
    // Second page's job has no locations, so its detail fallback is title-only.
    const page1 = JSON.stringify({ items: [job("b", "Designer", [])], totalPages: 2 });

    const fetcher = new FakeFetcher({
      [listUrl(0)]: { statusCode: 200, finalUrl: listUrl(0), bodyText: page0 },
      [listUrl(1)]: { statusCode: 200, finalUrl: listUrl(1), bodyText: page1 },
      // No detail routes registered → both 404 → both fall back.
    });

    const result = await new RipplingConnector().fetchPostings(SLUG, fetcher);
    if (!result.ok) throw new Error(`expected ok, got: ${result.warning}`);

    expect(result.postings).toHaveLength(2);
    const designer = result.postings.find((p) => p.title === "Designer");
    expect(designer?.location).toBeUndefined();
    expect(designer?.description).toBe("Designer");
    const engineer = result.postings.find((p) => p.title === "Engineer");
    expect(engineer?.description).toBe("Engineer — Remote");
    expect(result.partial).toBeUndefined();
  });

  it("reads a list as partial when a job repeats across pages or it ends early", async () => {
    const job = (id: string) => ({
      id,
      name: id,
      url: `https://ats.rippling.com/${SLUG}/jobs/${id}`,
    });
    const respond = (body: unknown) => ({
      statusCode: 200,
      finalUrl: "",
      bodyText: JSON.stringify(body),
    });

    // "a" shows up on both pages, so some other job was never listed.
    const shifted = new FakeFetcher({
      [listUrl(0)]: respond({ items: [job("a")], totalPages: 2 }),
      [listUrl(1)]: respond({ items: [job("a")], totalPages: 2 }),
    });
    const repeated = await new RipplingConnector().fetchPostings(SLUG, shifted);
    if (!repeated.ok) throw new Error(repeated.warning);
    expect(repeated.postings).toHaveLength(1);
    expect(repeated.partial).toBe("1 job(s) repeated across pages");

    // A full last page: a job posted mid-read spilled onto the next page, which is read too.
    const full = Array.from({ length: 1000 }, (_, i) => job(`j${i}`));
    const grown = new FakeFetcher({
      [listUrl(0)]: respond({ items: full, totalPages: 1 }),
      [listUrl(1)]: respond({ items: [job("late")], totalPages: 2 }),
    });
    const spilled = await new RipplingConnector().fetchPostings(SLUG, grown);
    if (!spilled.ok) throw new Error(spilled.warning);
    expect(spilled.postings).toHaveLength(1001);
    expect(spilled.partial).toBeUndefined();

    // An empty page before the last page the first one reported.
    const short = new FakeFetcher({
      [listUrl(0)]: respond({ items: [job("a")], totalPages: 3 }),
      [listUrl(1)]: respond({ items: [], totalPages: 0 }),
    });
    const ended = await new RipplingConnector().fetchPostings(SLUG, short);
    if (!ended.ok) throw new Error(ended.warning);
    expect(ended.partial).toBe("ended at page 2 of 3");
  });

  it("keeps every place of a job open in several, as one posting", async () => {
    const fetcher = new FakeFetcher({
      [LIST]: {
        statusCode: 200,
        finalUrl: LIST,
        bodyText: JSON.stringify({
          items: [
            {
              id: "v1",
              name: "Veterinarian",
              url: `https://ats.rippling.com/${SLUG}/jobs/v1`,
              locations: [
                { name: "Tampa, FL", workplaceType: "ON_SITE" },
                { name: "Atlanta, GA", workplaceType: "ON_SITE" },
              ],
            },
          ],
          totalPages: 1,
        }),
      },
    });
    const result = await new RipplingConnector().fetchPostings(SLUG, fetcher);
    if (!result.ok) throw new Error(result.warning);
    expect(result.postings).toHaveLength(1);
    expect(result.postings[0]?.location).toBe("Tampa, FL; Atlanta, GA");
    expect(result.partial).toBeUndefined();
  });

  it("reports a board longer than the page cap as partial", async () => {
    const full = (n: number) => ({
      statusCode: 200,
      finalUrl: listUrl(n),
      bodyText: JSON.stringify({
        items: Array.from({ length: 1000 }, (_, i) => ({
          id: `${n}-${i}`,
          name: "Role",
          url: `https://ats.rippling.com/${SLUG}/jobs/${n}-${i}`,
        })),
        totalPages: 3,
      }),
    });
    const fetcher = new FakeFetcher({ [listUrl(0)]: full(0), [listUrl(1)]: full(1) });
    const result = await new RipplingConnector().fetchPostings(SLUG, fetcher);
    if (!result.ok) throw new Error(result.warning);
    expect(result.postings).toHaveLength(2000);
    expect(result.partial).toBe("stopped after 2 pages");
  });

  it("fails (not empty) for a malformed list feed", async () => {
    const fetcher = new FakeFetcher({
      [LIST]: { statusCode: 200, finalUrl: LIST, bodyText: '{"items":[{"nope":true}]}' },
    });
    expect(await new RipplingConnector().fetchPostings(SLUG, fetcher)).toEqual({
      ok: false,
      warning: "response failed schema validation at items[0].id",
    });
  });

  it("fails for a non-200 list status", async () => {
    const fetcher = new FakeFetcher({
      [LIST]: { statusCode: 500, finalUrl: LIST, bodyText: "" },
    });
    expect((await new RipplingConnector().fetchPostings(SLUG, fetcher)).ok).toBe(false);
  });
});

describe("RipplingConnector — remote field", () => {
  it("sets remote=true when any location has workplaceType REMOTE", async () => {
    const listBody = JSON.stringify({
      items: [
        {
          id: "r1",
          name: "Remote Job",
          url: "https://ats.rippling.com/slug/jobs/r1",
          locations: [{ name: "Remote (US)", workplaceType: "REMOTE" }],
        },
      ],
      page: 0,
      pageSize: 50,
      totalPages: 1,
    });
    const fetcher = new FakeFetcher({
      [LIST]: { statusCode: 200, finalUrl: LIST, bodyText: listBody },
    });
    const result = await new RipplingConnector().fetchPostings(SLUG, fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBe(true);
  });

  it("sets remote=false when locations are present and none are REMOTE", async () => {
    const listBody = JSON.stringify({
      items: [
        {
          id: "o1",
          name: "Office Job",
          url: "https://ats.rippling.com/slug/jobs/o1",
          locations: [{ name: "San Francisco, CA", workplaceType: "ON_SITE" }],
        },
      ],
      page: 0,
      pageSize: 50,
      totalPages: 1,
    });
    const fetcher = new FakeFetcher({
      [LIST]: { statusCode: 200, finalUrl: LIST, bodyText: listBody },
    });
    const result = await new RipplingConnector().fetchPostings(SLUG, fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBe(false);
  });

  it("leaves remote undefined when locations array is absent", async () => {
    const listBody = JSON.stringify({
      items: [
        {
          id: "n1",
          name: "Unknown Location",
          url: "https://ats.rippling.com/slug/jobs/n1",
        },
      ],
      page: 0,
      pageSize: 50,
      totalPages: 1,
    });
    const fetcher = new FakeFetcher({
      [LIST]: { statusCode: 200, finalUrl: LIST, bodyText: listBody },
    });
    const result = await new RipplingConnector().fetchPostings(SLUG, fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBeUndefined();
  });

  it("leaves remote undefined when some locations lack workplaceType and none are REMOTE", async () => {
    const listBody = JSON.stringify({
      items: [
        {
          id: "p1",
          name: "Partial Location",
          url: "https://ats.rippling.com/slug/jobs/p1",
          locations: [
            { name: "San Francisco, CA", workplaceType: "ON_SITE" },
            { name: "Austin, TX" },
          ],
        },
      ],
      page: 0,
      pageSize: 50,
      totalPages: 1,
    });
    const fetcher = new FakeFetcher({
      [LIST]: { statusCode: 200, finalUrl: LIST, bodyText: listBody },
    });
    const result = await new RipplingConnector().fetchPostings(SLUG, fetcher);
    if (!result.ok) throw new Error("expected ok");
    expect(result.postings[0]?.remote).toBeUndefined();
  });
});

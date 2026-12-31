import { makePostingId } from "@app/discovery/posting-id";
import { describe, expect, test } from "vitest";
import { PostgresScanStore } from "./postgres-scan-store";

// Minimal fake of porsager's tagged-template `sql`. Captures the values array of each call.
// `responses` is either a single array shared by every call (legacy, most tests) or a function
// that inspects the query text and returns rows tailored to that specific call.
function fakeSql(responses: unknown[] | ((sqlText: string) => unknown[])) {
  const calls: { strings: readonly string[]; values: unknown[] }[] = [];
  const fn = (strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ strings: [...strings], values });
    const rows = typeof responses === "function" ? responses(strings.join("")) : responses;
    return Promise.resolve(rows);
  };
  return Object.assign(fn, { calls });
}

describe("PostgresScanStore.startScan", () => {
  test("threads the scan kind into the insert", async () => {
    const sql = fakeSql([{ id: "42" }]);
    const store = new PostgresScanStore(sql as never);
    const id = await store.startScan("incremental");
    expect(id).toBe(42);
    const insert = sql.calls.find((c) => c.strings.join("").includes("INSERT INTO scans"));
    expect(insert?.values).toContain("incremental");
  });

  test("defaults to full when no kind is passed", async () => {
    const sql = fakeSql([{ id: "1" }]);
    const store = new PostgresScanStore(sql as never);
    await store.startScan();
    const insert = sql.calls.find((c) => c.strings.join("").includes("INSERT INTO scans"));
    expect(insert?.values).toContain("full");
  });
});

describe("PostgresScanStore.recordDirectory", () => {
  test("honors computeRemoved:false", async () => {
    // Fake returns a pre-existing company (so isBaseline is false) and a prev scan id that matches
    // that company's last_seen_scan (so it's a removed-diff candidate). The companies arg below both
    // omits that existing company (removed candidate) and adds a new one (new-company candidate), so
    // if computeRemoved were not gating the diff, both newCompanies and removedCompanies would be
    // non-empty. The empty result is achievable only via the `!computeRemoved` branch.
    const sql = fakeSql((sqlText) => {
      if (sqlText.includes("SELECT careers_url, name, last_seen_scan FROM companies")) {
        return [{ careers_url: "https://existing.co", name: "Existing", last_seen_scan: "3" }];
      }
      if (sqlText.includes("SELECT MAX(id) AS id FROM scans")) {
        return [{ id: "3" }];
      }
      // Chunked upsert into companies.
      return [];
    });
    const store = new PostgresScanStore(sql as never);
    const diff = await store.recordDirectory(5, [{ careersUrl: "https://new.co" }], {
      computeRemoved: false,
    });
    expect(diff).toEqual({ newCompanies: [], removedCompanies: [] });
  });
});

describe("PostgresScanStore.getPostingDescriptions", () => {
  test("reads the stored descriptions in one query, and none for no ids", async () => {
    const sql = Object.assign(fakeSql([{ id: "p1", description: "stored text" }]), {
      array: (values: unknown[]) => values,
    });
    const store = new PostgresScanStore(sql as never);
    expect(await store.getPostingDescriptions([])).toEqual(new Map());
    expect(sql.calls).toHaveLength(0);
    expect(await store.getPostingDescriptions(["p1", "missing"])).toEqual(
      new Map([["p1", "stored text"]]),
    );
    expect(sql.calls).toHaveLength(1);
    expect(sql.calls[0]?.values).toEqual([["p1", "missing"]]);
  });
});

describe("PostgresScanStore.pruneExpiredPostings", () => {
  test("deletes only postings expired longer than the retention window", async () => {
    const sql = fakeSql(Object.assign([], { count: 7 }));
    const store = new PostgresScanStore(sql as never);
    const pruned = await store.pruneExpiredPostings(30);
    expect(pruned).toBe(7);
    const del = sql.calls.find((c) => c.strings.join("").includes("DELETE FROM postings"));
    const query = del?.strings.join("") ?? "";
    // Live postings (expired_at IS NULL) must never be touched — they are the feed.
    expect(query).toContain("expired_at IS NOT NULL");
    expect(query).toContain("make_interval(days =>");
    expect(del?.values).toEqual([30]);
  });

  test.each([0, -1, Number.NaN])("is a no-op when retention is %s", async (days) => {
    const sql = fakeSql([]);
    const store = new PostgresScanStore(sql as never);
    expect(await store.pruneExpiredPostings(days)).toBe(0);
    expect(sql.calls).toHaveLength(0);
  });
});

describe("PostgresScanStore.rekeyPostings", () => {
  const url = "https://boards.greenhouse.io/acme/jobs/1";
  const stored = [
    {
      id: "old",
      url,
      title: "Senior Engineer",
      source: "greenhouse",
      expired_at: null,
      fetched_at: new Date("2026-12-10T00:00:00Z"),
    },
    {
      id: "older",
      url: `${url}/`,
      title: "Engineer",
      source: "greenhouse",
      expired_at: new Date("2026-12-09T00:00:00Z"),
      fetched_at: new Date("2026-12-01T00:00:00Z"),
    },
  ];

  /** `fakeSql`, also callable as `sql(values)` the way porsager builds a VALUES or IN list. */
  function sqlWithLists(rows: unknown[]) {
    const tagged = fakeSql((text) => (text.includes("FROM postings") ? rows : []));
    const sql = (first: unknown, ...rest: unknown[]) =>
      Array.isArray(first) && !("raw" in first)
        ? { list: first }
        : tagged(first as TemplateStringsArray, ...rest);
    return Object.assign(sql, { calls: tagged.calls });
  }

  test("renames each job's kept row and expires its duplicates under their old ids", async () => {
    // The older copy is live too here, so it needs expiring.
    const sql = sqlWithLists([stored[0], { ...stored[1], expired_at: null }]);
    const result = await new PostgresScanStore(sql as never).rekeyPostings();
    const keptId = makePostingId({ source: "greenhouse", title: "", url });
    expect(result).toEqual({ renamed: 1, duplicates: 1 });
    const rename = sql.calls.find((c) => c.strings.join("").includes("SET id = v.to_id"));
    expect(rename?.values).toEqual([{ list: [["old", keptId]] }]);
    const expire = sql.calls.find((c) => c.strings.join("").includes("expired_at = now()"));
    expect(expire?.values).toEqual([{ list: ["older"] }]);
  });

  test("changes nothing once the ids are current", async () => {
    const keptId = makePostingId({ source: "greenhouse", title: "", url });
    const sql = sqlWithLists([{ ...stored[0], id: keptId }]);
    expect(await new PostgresScanStore(sql as never).rekeyPostings()).toEqual({
      renamed: 0,
      duplicates: 0,
    });
    expect(sql.calls).toHaveLength(1);
  });

  test("leaves an already expired duplicate alone", async () => {
    const sql = sqlWithLists(stored);
    expect(await new PostgresScanStore(sql as never).rekeyPostings()).toEqual({
      renamed: 1,
      duplicates: 0,
    });
    expect(sql.calls.some((c) => c.strings.join("").includes("expired_at = now()"))).toBe(false);
  });
});

describe("PostgresScanStore source health", () => {
  test("reads the recent counts recorded for a kind", async () => {
    const sql = fakeSql([{ source_counts: { greenhouse: 40 } }, { source_counts: "bad" }]);
    const store = new PostgresScanStore(sql as never);
    expect(await store.recentSourceCounts("full", 3)).toEqual([{ greenhouse: 40 }]);
    expect(sql.calls[0]?.values).toEqual(["full", 3]);
  });

  test("records why a scan stopped", async () => {
    const sql = fakeSql([]);
    await new PostgresScanStore(sql as never).failScan(7, "connection reset");
    expect(sql.calls[0]?.values).toEqual(["connection reset", 7]);
  });
});

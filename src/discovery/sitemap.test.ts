import { describe, expect, it } from "vitest";
import { MAX_SITEMAP_FILES, parseSitemap, readSitemap } from "./sitemap";

const urlset = (urls: { loc: string; lastmod?: string }[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls
    .map(
      (u) => `<url><loc>${u.loc}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ""}</url>`,
    )
    .join("")}</urlset>`;

const index = (locs: string[]) =>
  `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${locs
    .map((loc) => `<sitemap><loc>${loc}</loc></sitemap>`)
    .join("")}</sitemapindex>`;

describe("parseSitemap", () => {
  it("reads locs and lastmods, decoding entities and CDATA", () => {
    const xml = `<urlset><url><loc> https://a.example/jobs/1?x=1&amp;y=2 </loc><lastmod>2026-12-01</lastmod></url>
      <url><loc><![CDATA[https://a.example/jobs/2]]></loc></url><url><lastmod>2026-12-02</lastmod></url></urlset>`;
    expect(parseSitemap(xml)).toEqual({
      kind: "urlset",
      entries: [
        { loc: "https://a.example/jobs/1?x=1&y=2", lastmod: "2026-12-01" },
        { loc: "https://a.example/jobs/2" },
      ],
    });
  });

  it("tells an index from a urlset, with namespace prefixes", () => {
    const xml = `<sm:sitemapindex xmlns:sm="x"><sm:sitemap><sm:loc>https://a.example/s1.xml</sm:loc></sm:sitemap></sm:sitemapindex>`;
    expect(parseSitemap(xml)).toEqual({
      kind: "index",
      entries: [{ loc: "https://a.example/s1.xml" }],
    });
  });
});

describe("readSitemap", () => {
  const serve = (files: Record<string, string>) => {
    const asked: string[] = [];
    return {
      asked,
      fetchText: async (url: string) => {
        asked.push(url);
        return files[url];
      },
    };
  };

  it("returns a urlset's entries", async () => {
    const { fetchText } = serve({
      "https://a.example/sitemap.xml": urlset([{ loc: "https://a.example/j" }]),
    });
    expect(await readSitemap("https://a.example/sitemap.xml", { fetchText })).toEqual({
      ok: true,
      entries: [{ loc: "https://a.example/j" }],
    });
  });

  it("follows one index level to same-host children only", async () => {
    const files = serve({
      "https://a.example/sitemap.xml": index([
        "https://a.example/jobs.xml",
        "https://evil.example/jobs.xml",
        "https://a.example/nested.xml",
      ]),
      "https://a.example/jobs.xml": urlset([
        { loc: "https://a.example/jobs/1", lastmod: "2026-12-01" },
      ]),
      "https://a.example/nested.xml": index(["https://a.example/deeper.xml"]),
    });
    const read = await readSitemap("https://a.example/sitemap.xml", { fetchText: files.fetchText });
    expect(read).toEqual({
      ok: true,
      entries: [{ loc: "https://a.example/jobs/1", lastmod: "2026-12-01" }],
    });
    expect(files.asked).not.toContain("https://evil.example/jobs.xml");
    expect(files.asked).not.toContain("https://a.example/deeper.xml");
  });

  it("says missing or incomplete instead of returning a short list", async () => {
    const files = serve({
      "https://a.example/sitemap.xml": index([
        "https://a.example/1.xml",
        "https://a.example/2.xml",
      ]),
      "https://a.example/1.xml": urlset([{ loc: "https://a.example/jobs/1" }]),
    });
    expect(await readSitemap("https://a.example/none.xml", files)).toEqual({
      ok: false,
      reason: "missing",
    });
    expect(await readSitemap("https://a.example/sitemap.xml", files)).toEqual({
      ok: false,
      reason: "incomplete",
    });
    // Told to stop before every child is read (the site blocked us): incomplete too.
    const timed = serve({
      "https://a.example/sitemap.xml": index(["https://a.example/1.xml"]),
      "https://a.example/1.xml": urlset([]),
    });
    expect(
      await readSitemap("https://a.example/sitemap.xml", { ...timed, shouldStop: () => true }),
    ).toEqual({ ok: false, reason: "incomplete" });
    expect(timed.asked).toEqual(["https://a.example/sitemap.xml"]);
  });

  it("won't read an index with too many children, unless the caller picks fewer", async () => {
    const children = Array.from(
      { length: MAX_SITEMAP_FILES + 1 },
      (_, i) => `https://a.example/s${i}.xml`,
    );
    const files = serve({
      "https://a.example/sitemap.xml": index(children),
      "https://a.example/s3.xml": urlset([{ loc: "https://a.example/jobs/3" }]),
    });
    expect(await readSitemap("https://a.example/sitemap.xml", files)).toEqual({
      ok: false,
      reason: "incomplete",
    });
    const picked = await readSitemap("https://a.example/sitemap.xml", {
      ...files,
      pickChildren: (all) => all.filter((c) => c.loc.endsWith("s3.xml")),
    });
    expect(picked).toEqual({ ok: true, entries: [{ loc: "https://a.example/jobs/3" }] });
  });
});

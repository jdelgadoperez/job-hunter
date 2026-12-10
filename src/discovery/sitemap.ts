/**
 * Reading XML sitemaps (sitemaps.org): a `<urlset>` of page URLs, each with an optional `lastmod`,
 * or a `<sitemapindex>` pointing at child sitemaps. Shared by the Phenom connector (which reads a
 * site's job ids from it) and the sitemap + JobPosting connector (which reads job page URLs and uses
 * `lastmod` to skip unchanged pages). The caller supplies the fetch, so each keeps its own politeness,
 * retry and robots rules.
 */

export type SitemapEntry = { loc: string; lastmod?: string };

export type ParsedSitemap = { kind: "index" | "urlset"; entries: SitemapEntry[] };

/** Child sitemaps read from one index, at most. */
export const MAX_SITEMAP_FILES = 20;

const XML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

function decodeXml(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(?:amp|lt|gt|quot|apos);/g, (entity) => XML_ENTITIES[entity] ?? entity)
    .trim();
}

function tagText(block: string, tag: string): string | undefined {
  const match = new RegExp(`<(?:[\\w-]+:)?${tag}>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, "i").exec(
    block,
  );
  const text = match?.[1] === undefined ? undefined : decodeXml(match[1]);
  return text || undefined;
}

/** Parse a sitemap or sitemap index. Entries without a `<loc>` are dropped. */
export function parseSitemap(xml: string): ParsedSitemap {
  const kind = /<(?:[\w-]+:)?sitemapindex[\s>]/i.test(xml) ? "index" : "urlset";
  const tag = kind === "index" ? "sitemap" : "url";
  const entries: SitemapEntry[] = [];
  const blocks = new RegExp(`<(?:[\\w-]+:)?${tag}[\\s>][\\s\\S]*?</(?:[\\w-]+:)?${tag}>`, "gi");
  for (const [block] of xml.matchAll(blocks)) {
    const loc = tagText(block, "loc");
    if (!loc) continue;
    const lastmod = tagText(block, "lastmod");
    entries.push(lastmod ? { loc, lastmod } : { loc });
  }
  return { kind, entries };
}

export type ReadSitemapOptions = {
  /** The page body, or undefined when it can't be read. */
  fetchText: (url: string) => Promise<string | undefined>;
  /** Choose which of an index's children to read (default: all of them). An index with more than
   *  `MAX_SITEMAP_FILES` chosen children is not read: a partial list would pass for a whole one. */
  pickChildren?: (children: SitemapEntry[]) => SitemapEntry[];
  /** Stop before the next request once true (e.g. the site blocked us); the read then counts as incomplete. */
  shouldStop?: () => boolean;
};

/** A sitemap's page entries, or why there are none: `missing` (the file can't be read) or
 *  `incomplete` (an index whose children couldn't all be read). */
export type SitemapRead =
  | { ok: true; entries: SitemapEntry[] }
  | { ok: false; reason: "missing" | "incomplete" };

/**
 * Every page entry in the sitemap at `url`, following one index level to children on the same host.
 * An index with a child that can't be read is `incomplete`, never a shorter list: pages it missed
 * would look gone.
 */
export async function readSitemap(url: string, options: ReadSitemapOptions): Promise<SitemapRead> {
  const top = await options.fetchText(url);
  if (top === undefined) return { ok: false, reason: "missing" };
  const parsed = parseSitemap(top);
  if (parsed.kind === "urlset") return { ok: true, entries: parsed.entries };
  const incomplete = { ok: false, reason: "incomplete" } as const;

  const host = new URL(url).hostname;
  const sameHost = parsed.entries.filter(({ loc }) => hostOf(loc) === host);
  const children = options.pickChildren ? options.pickChildren(sameHost) : sameHost;
  if (children.length > MAX_SITEMAP_FILES) return incomplete;
  const entries: SitemapEntry[] = [];
  for (const child of children) {
    if (options.shouldStop?.()) return incomplete;
    const body = await options.fetchText(child.loc);
    if (body === undefined) return incomplete;
    const nested = parseSitemap(body);
    // One index level only: an index inside an index is skipped, not followed.
    if (nested.kind === "urlset") entries.push(...nested.entries);
  }
  return { ok: true, entries };
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

import { createHash } from "node:crypto";
import type { JobPosting, Warning } from "@app/domain/types";
import { isRemote } from "@app/matching/remote-filter";
import { errorMessage } from "@app/net/error-message";
import type { Fetcher } from "@app/net/fetcher";
import { makePostingId } from "../posting-id";
import type { PostingFeed, PostingFeedResult } from "./posting-feed";

/** The `source` prefix for postings from a user-added job-board feed (see `boardFeedSource`). */
export const JOB_BOARD_FEED_SOURCE = "job-board-feed";

/** Most items read from one feed, so a huge feed can't flood a scan. */
export const MAX_FEED_ITEMS = 500;

/** A job-board feed the user added: an RSS 2.0 or Atom URL, with an optional display name. */
export type JobBoardFeedConfig = { url: string; name?: string };

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Decode XML/HTML entities. `keep` names decoded characters to leave escaped as written. */
function decodeEntities(text: string, keep: ReadonlySet<string> = new Set()): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    let decoded: string | undefined;
    if (code[0] === "#") {
      const n =
        code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      decoded = Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : undefined;
    } else {
      decoded = ENTITIES[code.toLowerCase()];
    }
    return decoded === undefined || keep.has(decoded) ? whole : decoded;
  });
}

/** Element text: CDATA unwrapped, entities decoded (so escaped HTML becomes HTML), trimmed. */
function textOf(raw: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  return (cdata ? (cdata[1] ?? "") : decodeEntities(raw)).trim();
}

/** HTML to plain text: block tags become line breaks, other tags are dropped. */
export function plainText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
      .replace(/<\s*(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

/** An element's attributes and its raw (undecoded) inner markup. */
type RawElement = { attrs: string; inner: string };

/** The first child element whose (local) name matches and that has text. */
function element(block: string, names: string[]): RawElement | undefined {
  for (const name of names) {
    const pattern = new RegExp(
      // `(?<!/)>` skips self-closing tags (`<atom:link … />`), which have no text to read.
      String.raw`<(?:[\w-]+:)?${name}(\s[^>]*?)?(?<!/)>([\s\S]*?)</(?:[\w-]+:)?${name}>`,
      "i",
    );
    const match = pattern.exec(block);
    if (match && textOf(match[2] ?? "")) return { attrs: match[1] ?? "", inner: match[2] ?? "" };
  }
  return undefined;
}

/** The first child element whose (local) name matches, as text. */
function child(block: string, names: string[]): string | undefined {
  const el = element(block, names);
  return el ? textOf(el.inner) : undefined;
}

/** Characters a plain-text field's second decode leaves escaped, named or numeric (see `plainField`). */
const KEEP_ESCAPED: ReadonlySet<string> = new Set(["<", ">"]);

/**
 * A field that holds plain text (title, company, location), read so that each layer of escaping is
 * undone once (#230). Two cases carry HTML and go through `plainText`, as before: CDATA (whose
 * content is commonly HTML, with its own entities) and Atom's `type="html"`/`"xhtml"`. Anything
 * else is plain text that XML has escaped once: it's decoded once and never tag-stripped, so a
 * `<Remote>` in a title is kept as text.
 *
 * Feeds that escape their text twice (`R&amp;amp;D`, `&amp;#8217;`) are tolerated on purpose: after
 * the XML decode, entities are decoded a second time, except those for `<` and `>` (`&lt;`,
 * `&#60;`, `&#x3e;`…), which are kept as written. A title can then show a literal `&lt;`, but it
 * never gains angle brackets the feed didn't send.
 */
function plainField(el: RawElement | undefined): string | undefined {
  if (!el) return undefined;
  const isCdata = /^\s*<!\[CDATA\[/.test(el.inner);
  const isHtml = isCdata || /\btype\s*=\s*["'](?:html|xhtml)["']/i.test(el.attrs);
  const once = textOf(el.inner);
  const text = isHtml
    ? plainText(once)
    : decodeEntities(once, KEEP_ESCAPED).replace(/\s+/g, " ").trim();
  return text || undefined;
}

/** The first matching child element read as a plain-text field (see `plainField`). */
function field(block: string, names: string[]): string | undefined {
  return plainField(element(block, names));
}

/** The raw inner markup of the first `<name>` element (not decoded), e.g. Atom's `<author>`. */
function innerOf(block: string, name: string): string | undefined {
  return new RegExp(
    String.raw`<(?:[\w-]+:)?${name}(?:\s[^>]*?)?(?<!/)>([\s\S]*?)</(?:[\w-]+:)?${name}>`,
    "i",
  ).exec(block)?.[1];
}

/** Atom `<link href="…"/>`, preferring rel="alternate" (or no rel). */
function atomLink(block: string): string | undefined {
  const links = [...block.matchAll(/<link\b([^>]*)\/?>/gi)].map((m) => m[1] ?? "");
  const attr = (attrs: string, name: string) =>
    new RegExp(String.raw`\b${name}\s*=\s*["']([^"']*)["']`, "i").exec(attrs)?.[1];
  const preferred =
    links.find((attrs) => {
      const rel = attr(attrs, "rel");
      return rel === undefined || rel === "alternate";
    }) ?? links[0];
  const href = preferred ? attr(preferred, "href") : undefined;
  return href ? decodeEntities(href) : undefined;
}

function absoluteUrl(raw: string, base: string): string | undefined {
  try {
    const url = new URL(raw, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Fields read from one feed item, before it becomes a `JobPosting`. */
export type FeedItem = {
  title: string;
  url: string;
  description: string;
  company?: string;
  location?: string;
  postedAt?: Date;
};

/**
 * Parse an RSS 2.0 or Atom document into items. Lenient by design: an item without a title or a
 * usable http(s) link is skipped, and unknown elements are ignored. Company and location aren't
 * standard in either format, so the common extension names are tried (`company`, `employer`,
 * `hiringOrganization`, `location`, `city`…), falling back to `author`/`dc:creator` for company.
 */
export function parseJobFeed(xml: string, feedUrl: string): { title?: string; items: FeedItem[] } {
  const isAtom = /<feed\b[^>]*>/i.test(xml) && !/<rss\b/i.test(xml);
  const tag = isAtom ? "entry" : "item";
  const blocks = [...xml.matchAll(new RegExp(String.raw`<${tag}\b[^>]*>([\s\S]*?)</${tag}>`, "gi"))]
    .map((m) => m[1] ?? "")
    .slice(0, MAX_FEED_ITEMS);
  const head = xml.split(new RegExp(String.raw`<${tag}\b`, "i"))[0] ?? "";
  const items: FeedItem[] = [];
  for (const block of blocks) {
    const title = field(block, ["title"]);
    const link = isAtom ? atomLink(block) : child(block, ["link"]);
    // A `<guid>` is often an opaque id ("8812"), so it only stands in for a missing link when it is
    // already an absolute URL; resolving it against the feed URL would invent a broken link.
    const guid = isAtom ? undefined : child(block, ["guid"]);
    const url = link
      ? absoluteUrl(link, feedUrl)
      : guid
        ? absoluteUrl(guid, "invalid:")
        : undefined;
    if (!title || !url) continue;
    const description = plainText(
      child(block, ["encoded", "content", "description", "summary"]) ?? "",
    );
    const company = field(block, ["company", "employer", "hiringOrganization", "companyName"]);
    const author = isAtom
      ? field(innerOf(block, "author") ?? "", ["name"])
      : field(block, ["creator", "author"]);
    const location = field(block, ["location", "joblocation", "city", "region"]);
    const dateText = child(block, ["pubDate", "published", "updated", "date"]);
    const date = dateText ? new Date(dateText) : undefined;
    items.push({
      title,
      url,
      description,
      ...(company || author ? { company: company ?? author } : {}),
      ...(location ? { location } : {}),
      ...(date && !Number.isNaN(date.getTime()) ? { postedAt: date } : {}),
    });
  }
  const feedTitle = field(head, ["title"]);
  return { ...(feedTitle ? { title: feedTitle } : {}), items };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * The `source` stamped on one feed's postings: the prefix, the feed's host and a short hash of its
 * full URL, e.g. `job-board-feed:jobs.example.org:1a2b3c4d`. Keyed per feed so that when one feed
 * fails to load, a scan holds off expiry for that feed's postings only (`runSourcing`), not for every
 * board feed's, even two saved searches on the same board. The URL itself is never included: a
 * saved-search URL can carry a private token, and the source is shown in the dashboard.
 */
export function boardFeedSource(feedUrl: string): string {
  const hash = createHash("sha256").update(feedUrl).digest("hex").slice(0, 8);
  let host: string | undefined;
  try {
    host = new URL(feedUrl).hostname.replace(/^www\./, "") || undefined;
  } catch {
    host = undefined;
  }
  return host ? `${JOB_BOARD_FEED_SOURCE}:${host}:${hash}` : `${JOB_BOARD_FEED_SOURCE}:${hash}`;
}

/** Whether `source` is a per-feed job-board source made by `boardFeedSource`. */
export function isBoardFeedSource(source: string): boolean {
  return source.startsWith(`${JOB_BOARD_FEED_SOURCE}:`);
}

/**
 * A user-added RSS/Atom feed from a job board (for example a saved search on a professional
 * association's career center). Read only on the user's own scans; never published to the hosted
 * feed. Degrades to a `Warning`, never throws.
 */
export class JobBoardFeed implements PostingFeed {
  readonly source: string;

  constructor(
    private readonly config: JobBoardFeedConfig,
    private readonly fetcher: Fetcher,
  ) {
    this.source = boardFeedSource(config.url);
  }

  async fetch(): Promise<PostingFeedResult> {
    const label = this.config.name ?? hostOf(this.config.url);
    const warn = (message: string): PostingFeedResult => ({
      postings: [],
      // The bare prefix, not the per-feed source: the message already names the feed.
      warnings: [{ source: JOB_BOARD_FEED_SOURCE, message: `${label}: ${message}` } as Warning],
    });
    let bodyText: string;
    try {
      const res = await this.fetcher.fetch(this.config.url);
      if (res.statusCode < 200 || res.statusCode >= 300) return warn(`HTTP ${res.statusCode}`);
      bodyText = res.bodyText;
    } catch (error) {
      return warn(errorMessage(error));
    }
    if (!/<(rss|feed|rdf:RDF)\b/i.test(bodyText)) return warn("not an RSS or Atom feed");

    const { title, items } = parseJobFeed(bodyText, this.config.url);
    const fallbackCompany = this.config.name ?? title ?? hostOf(this.config.url);
    const fetchedAt = new Date();
    const postings = items.map((item): JobPosting => {
      const company = item.company || fallbackCompany;
      // `isRemote` treats a missing location as remote; only a stated one counts here. Set it either
      // way: an unset flag falls back to `isRemote(location)`, which would call it remote.
      const remote =
        (item.location !== undefined && isRemote(item.location)) || /\bremote\b/i.test(item.title);
      return {
        // Key the id on the item's own company, else the feed URL, never on the display name or
        // the feed's title: renaming a feed must not turn every posting into a new row.
        id: makePostingId({
          company: item.company ?? this.config.url,
          title: item.title,
          url: item.url,
        }),
        company,
        title: item.title,
        url: item.url,
        source: this.source,
        description: item.description,
        ...(item.location ? { location: item.location } : {}),
        remote,
        ...(item.postedAt ? { postedAt: item.postedAt } : {}),
        fetchedAt,
      };
    });
    return { postings, warnings: [] };
  }
}

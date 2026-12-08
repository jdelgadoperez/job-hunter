import { parseUkgUrl } from "./connectors/ukg";
import { type ResolvedAts, resolveAts } from "./resolve-ats";

/**
 * How a careers page on an employer's own domain led to a board job-hunter can read:
 * `redirect` — the page itself redirected onto the board; `embed` — the page embeds or links it.
 */
export type PageBoardSignal = "redirect" | "embed";

export type PageBoard = ResolvedAts & { signal: PageBoardSignal };

/** Hosts of the connected platforms, as they appear in embed scripts, iframes, links and inline
 *  config. A subdomain is required: the bare apex is the platform's marketing site, never a board. */
const ATS_URL =
  /(?:https?:)?\/\/((?:[a-z0-9-]+\.)+(?:greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|ultipro\.com|recruitee\.com|bamboohr\.com|breezy\.hr|rippling\.com|smartrecruiters\.com|workable\.com))(\/[^\s"'<>`\\)]*)?/gi;

/** A board slug taken from page HTML must be a plain slug before it goes into an API URL. */
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Path or subdomain values that name a platform's own pages or assets, never a customer board. */
const NOT_A_BOARD = new Set([
  "api",
  "app",
  "assets",
  "cdn",
  "embed",
  "help",
  "images",
  "img",
  "j",
  "js",
  "static",
  "support",
  "widget",
  "widgets",
  "www",
]);

/** Connectors whose board token is a URL rather than a slug. */
const URL_TOKEN_SOURCES = new Set(["workday", "ukg", "phenom"]);

/** A leading Workday locale segment (`en-US`, `fr-CA`, `de`). */
const LOCALE = /^[a-z]{2}(?:-[A-Za-z]{2})?$/;

/** Workday path segments that follow a site, never name one. */
const WORKDAY_SUBPATHS = new Set([
  "apply",
  "details",
  "introduceYourself",
  "job",
  "jobAlerts",
  "login",
  "userHome",
]);

/** Undo the escaping embeds come wrapped in: JSON (`https:\/\/`), and HTML entities in attributes. */
function unescapeHtml(html: string): string {
  return html
    .replace(/\\u002[fF]/g, "/")
    .replace(/\\\//g, "/")
    .replace(/&#x2[fF];|&#47;/g, "/")
    .replace(/&quot;|&#34;|&#x22;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&amp;/g, "&");
}

/** The board a platform API URL reads, as the board URL `resolveAts` understands; else null. */
function apiToBoardUrl(host: string, segments: string[]): string | null {
  const [a, b, c, d] = segments;
  if (host === "boards-api.greenhouse.io" && a === "v1" && b === "boards" && c) {
    return `https://boards.greenhouse.io/${c}`;
  }
  if (host === "api.ashbyhq.com" && a === "posting-api" && b === "job-board" && c) {
    return `https://jobs.ashbyhq.com/${c}`;
  }
  if (host === "api.lever.co" && a === "v0" && b === "postings" && c) {
    return `https://jobs.lever.co/${c}`;
  }
  if (host === "api.smartrecruiters.com" && a === "v1" && b === "companies" && c) {
    return `https://careers.smartrecruiters.com/${c}`;
  }
  if (host === "apply.workable.com" && a === "api" && c === "accounts" && d) {
    return `https://apply.workable.com/${d}`;
  }
  return null;
}

/** A Workday URL (careers site, job link or CXS API call) as its site URL, which the connector reads. */
function workdaySiteUrl(host: string, segments: string[]): string | null {
  let site: string | undefined;
  if (segments[0] === "wday" && segments[1] === "cxs") {
    site = segments[3];
  } else {
    // A leading locale (`/en-US/External`) is skipped when a site follows it. A bare two-letter
    // segment may itself be the site (`/us`, `/us/job/...`); a region-tagged one (`en-US`) never is.
    const [first, second] = segments;
    const siteFollows = second !== undefined && !WORKDAY_SUBPATHS.has(second);
    if (first !== undefined && LOCALE.test(first)) {
      site = siteFollows ? second : first.includes("-") ? undefined : first;
    } else {
      site = first;
    }
  }
  return site && SLUG.test(site) ? `https://${host}/${site}` : null;
}

/** Resolve one URL found in a page (or a page's final URL) to a board, normalized so links to one
 *  board compare equal. */
export function boardAt(raw: string): ResolvedAts | null {
  let url: URL;
  try {
    url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);

  let boardUrl = apiToBoardUrl(host, segments) ?? url.href;
  if (host.endsWith(".myworkdayjobs.com")) {
    const site = workdaySiteUrl(host, segments);
    if (!site) return null;
    boardUrl = site;
  } else if (host.endsWith(".ultipro.com")) {
    const board = parseUkgUrl(url.href);
    if (!board) return null;
    boardUrl = `${board.origin}/${board.tenant}/JobBoard/${board.jobBoardId}`;
  }

  const resolved = resolveAts(boardUrl);
  if (!resolved) return null;
  // Workday and UKG carry a URL rebuilt above from checked parts, and a Phenom token is a listed
  // site base; every other token is a slug.
  if (!URL_TOKEN_SOURCES.has(resolved.connector.source)) {
    const token = resolved.boardToken;
    if (!SLUG.test(token) || NOT_A_BOARD.has(token.toLowerCase())) return null;
  }
  return resolved;
}

/** Identity of a board, for comparing boards found in different places. */
export function boardKey(board: ResolvedAts): string {
  return `${board.connector.source}:${board.boardToken.toLowerCase()}`;
}

/**
 * The single connected board a careers page embeds or links to, found in script and iframe sources,
 * links and inline config. Null when there is none, or when the page names more than one distinct
 * board: a page listing several boards (a partner's, a portfolio company's) can't say which is the
 * employer's, so it is left to the browser fallback rather than importing someone else's jobs.
 */
export function findEmbeddedBoard(html: string): ResolvedAts | null {
  const boards = new Map<string, ResolvedAts>();
  for (const match of unescapeHtml(html).matchAll(ATS_URL)) {
    const resolved = boardAt(`https://${match[1]}${match[2] ?? "/"}`);
    if (!resolved) continue;
    const key = boardKey(resolved);
    if (!boards.has(key)) boards.set(key, resolved);
    if (boards.size > 1) return null;
  }
  const [only] = boards.values();
  return only ?? null;
}

/**
 * The connected board behind a careers page fetched over plain HTTP: the page's final URL when it
 * redirected onto a board, else the single board it embeds. Null when neither applies.
 */
export function resolvePageBoard(finalUrl: string, html: string): PageBoard | null {
  const redirected = boardAt(finalUrl);
  if (redirected) return { ...redirected, signal: "redirect" };
  const embedded = findEmbeddedBoard(html);
  return embedded ? { ...embedded, signal: "embed" } : null;
}

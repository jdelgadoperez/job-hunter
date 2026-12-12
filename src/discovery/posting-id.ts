import { createHash } from "node:crypto";

/**
 * Sources whose posting URL can be shared by several jobs, so the title has to be part of the id:
 * a rendered careers page whose JSON-LD omits each job's own URL falls back to the page's URL, and
 * a user-added RSS/Atom feed may link every item to the same search page.
 */
function urlMayBeShared(source: string): boolean {
  // `job-board-feed` is JOB_BOARD_FEED_SOURCE, written out to keep this module free of imports.
  return source === "browser" || source.startsWith("job-board-feed");
}

/**
 * Query parameters that only say where a click came from. They're dropped from the id so the same
 * job reached from two links is one posting. Anything else in the query (`gh_jid`, `jobId`, …)
 * can be what identifies the job, so it stays.
 */
const TRACKING_PARAM = /^(utm_\w+|gh_src|lever-(source|origin)|ccuid|iisn?|trk)$/i;

/**
 * Canonical form of a job's URL, used for its id: https, lower-case host without `www.`, no
 * fragment, no tracking parameters, the rest of the query sorted, no trailing slash. The path keeps
 * its case, since some boards' job ids are case-sensitive. ATS hosts whose job URLs carry the title
 * (Workday, SmartRecruiters, Breezy) are cut down to the job's own id, so a renamed job keeps its
 * posting. Undefined for anything that isn't an http(s) URL.
 */
export function canonicalJobUrl(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  let path = parsed.pathname.replace(/\/+$/, "");

  if (host.endsWith(".myworkdayjobs.com") || host.endsWith(".myworkdaysite.com")) {
    // /{lang?}/{site…}/job/{location}/{Title-Slug}_{REQ-ID}: keep the site and the requisition id
    // (which always has a digit, unlike a title that merely contains an underscore).
    // Workday paths are case-insensitive, and the site's spelling comes from whichever careers URL
    // was tracked, so the result is lower-cased.
    const match = /^(?:\/[a-z]{2}-[a-z]{2})?(\/.+?)\/job\/.*_([^/_]*\d[^/_]*)$/i.exec(path);
    if (match) path = `${match[1]}/job/${match[2]}`.toLowerCase();
  } else if (host === "jobs.smartrecruiters.com") {
    // /{Company}/{numeric id}-{title-slug}: the slug changes with the title, and the company's
    // spelling with the link it came from.
    path = path.replace(/^(\/[^/]+\/\d+)-[^/]*$/, "$1").toLowerCase();
  } else if (host.endsWith(".breezy.hr")) {
    // /p/{hex id}-{title-slug}: the same.
    path = path.replace(/^\/p\/([0-9a-f]+)-[^/]*$/i, "/p/$1");
  }

  const params = [...parsed.searchParams]
    .filter(([key, value]) => value !== "" && !TRACKING_PARAM.test(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const query = params.length > 0 ? `?${new URLSearchParams(params).toString()}` : "";
  return `https://${greenhouseHost(host)}${path}${query}`;
}

/** Greenhouse serves one board under two hosts; they're the same job. (The EU hosts are not.) */
function greenhouseHost(host: string): string {
  return host === "job-boards.greenhouse.io" ? "boards.greenhouse.io" : host;
}

/** A title with its case and runs of whitespace evened out. */
function canonicalTitle(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Stable identifier for a job posting: a hash of its canonical URL, plus its title for sources
 * whose URLs can be shared (`urlMayBeShared`) or for a URL that isn't one (then the raw text). Leaving the title and company out everywhere else
 * means an edited title, a changed company spelling or a tracking parameter doesn't turn one job
 * into two postings (and leave its score and saved/applied state on the old one). The same inputs
 * give the same id in the local SQLite store and the hosted Postgres feed. The `v2` prefix keeps
 * these ids apart from the older `company + title + url` ones, which `rekeyPostings` migrates.
 */
export function makePostingId(parts: { source: string; title: string; url: string }): string {
  const url = canonicalJobUrl(parts.url);
  const key =
    url === undefined || urlMayBeShared(parts.source)
      ? `v2\n${url ?? parts.url.trim()}\n${canonicalTitle(parts.title)}`
      : `v2\n${url}`;
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

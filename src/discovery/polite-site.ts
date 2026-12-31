import { errorMessage } from "@app/net/error-message";
import type { Fetcher, FetchInit, FetchResponse } from "@app/net/fetcher";
import { ALLOW_ALL, IDENTIFYING_USER_AGENT, parseRobots, type RobotsRules } from "./robots";

/**
 * The manners job-hunter keeps on careers sites it reads page by page. One `PoliteSites` lives for a
 * whole scan. The careers-page GET, the sitemap reader and the re-checks of its postings share each
 * site's one robots.txt read and its request spacing. A block ends the reader's and re-checks'
 * requests; a 429 or 503 ends the careers-page GET and the browser render too. The render only asks
 * whether it may go (`pageRefusal`): the browser's own requests aren't spaced.
 */

/** Minimum spacing between two requests to one site. */
const DEFAULT_DELAY_MS = 1_000;
/** Per-site politeness, not a scan limit: a slow `Crawl-delay` lowers the request cap to what fits
 *  in this span of spaced requests, so one slow site can't hold its lane for long. */
const CRAWL_DELAY_SPAN_MS = 3 * 60_000;

/** Statuses that mean "don't read this site": refused, throttled, or behind a challenge. */
const BLOCKING_STATUSES = new Set([401, 403, 429, 503]);
/** The blocks that ask every client to back off. The others (401, 403) may refuse only plain HTTP,
 *  so a careers page that answers one still gets a browser try. */
const BACK_OFF_STATUSES = new Set([429, 503]);

/** A line only a real robots.txt has. Such a file may name a `/captcha/` path without being one. */
const ROBOTS_LINE = /^\s*(user-agent|disallow|allow|sitemap)\s*:/im;

/** Bodies that are a bot challenge, not the page. */
const CHALLENGE_MARKERS = [
  "cf-chl",
  "challenge-platform",
  "just a moment...",
  "attention required! | cloudflare",
  "captcha",
];

const HEADERS = { "user-agent": IDENTIFYING_USER_AGENT };

export function asksToBackOff(statusCode: number): boolean {
  return BACK_OFF_STATUSES.has(statusCode);
}

/** `refused`: robots.txt itself answered 401, 403 or a challenge, which says nothing about what may
 *  be read. The plain-HTTP readers stop at it, but it doesn't disallow the careers page. */
export type RobotsRead =
  | { ok: true; rules: RobotsRules }
  | { ok: false; warning: string; refused: boolean; unreachable?: true };

export const ROBOTS_DISALLOWS = "robots.txt disallows the careers page; not read";

/** Why a careers page may not be read. `unreachable`: only because robots.txt couldn't be reached,
 *  which is a failure worth another try, not the site's answer. */
export type PageRefusal = { reason: string; unreachable?: true };

export type SiteResponse =
  | { kind: "response"; res: FetchResponse }
  | { kind: "failed"; reason: string }
  /** Not requested, or answered with a block: either way it says nothing about the page. */
  | { kind: "skipped" };

export type PacingOptions = {
  /** Waits between requests (tests pass a fake). */
  sleep?: (ms: number) => Promise<void>;
  /** Clock for request spacing (default `Date.now`). */
  clock?: () => number;
};

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isChallenge(body: string): boolean {
  const head = body.slice(0, 20_000).toLowerCase();
  return CHALLENGE_MARKERS.some((marker) => head.includes(marker));
}

/** Why a response is a block ("answered 403"), or undefined when it isn't one. */
function blockNote({ statusCode, bodyText }: FetchResponse): string | undefined {
  if (BLOCKING_STATUSES.has(statusCode)) return `answered ${statusCode}`;
  // Many sites' "not found" page loads a captcha with its contact form; the page is still gone.
  if (statusCode === 404 || statusCode === 410) return undefined;
  return isChallenge(bodyText) ? "served a bot challenge" : undefined;
}

function allows(rules: RobotsRules, url: URL): boolean {
  return rules.isAllowed(`${url.pathname}${url.search}`);
}

/** One host's robots.txt, request spacing and blocks. */
export class PoliteSite {
  /** Why the site stopped answering the plain-HTTP readers (a block or challenge). */
  blocked: string | undefined;
  /** The block was a 429 or 503, which stops the careers page and its render too. */
  private backOff = false;
  private robotsRead: Promise<RobotsRead> | undefined;
  private delayMs = DEFAULT_DELAY_MS;
  private lastAt: number | undefined;
  private queue: Promise<void> = Promise.resolve();
  private rechecks = 0;

  constructor(
    private readonly fetcher: Fetcher,
    private readonly sleep: (ms: number) => Promise<void>,
    private readonly clock: () => number,
  ) {}

  /** The site's robots.txt, read once. `origin` is where the first caller found the site. */
  robots(origin: string): Promise<RobotsRead> {
    this.robotsRead ??= this.readRobots(origin);
    return this.robotsRead;
  }

  /** How many spaced requests fit in the span one site may take. */
  get requestsPerSpan(): number {
    return Math.floor(CRAWL_DELAY_SPAN_MS / this.delayMs);
  }

  /** Why the careers page at `url` may be neither fetched nor rendered, or undefined when it may. */
  async pageRefusal(url: URL): Promise<PageRefusal | undefined> {
    if (this.backOff) return { reason: `site ${this.blocked}; not read` };
    const robots = await this.robots(url.origin);
    if (!robots.ok) {
      if (robots.refused) return undefined;
      return {
        reason: robots.warning,
        ...(robots.unreachable ? { unreachable: true as const } : {}),
      };
    }
    return allows(robots.rules, url) ? undefined : { reason: ROBOTS_DISALLOWS };
  }

  /** Forget a robots.txt that couldn't be reached, so a retry asks again. An answer is kept. */
  async forgetUnreachable(): Promise<void> {
    const robots = await this.robotsRead;
    if (robots && !robots.ok && robots.unreachable) this.robotsRead = undefined;
  }

  /** Record that the site asked to back off (a 429 or 503): nothing more is read this scan. */
  stop(statusCode: number): void {
    this.blocked = `answered ${statusCode}`;
    this.backOff = true;
  }

  /** A fetcher for the careers page: it takes the site's turns but keeps the caller's headers and
   *  returns any answer. It throws when the site asked to back off while the request waited. */
  spaced(): Fetcher {
    return {
      fetch: async (url: string, init?: FetchInit) => {
        await this.takeTurn();
        if (this.backOff) throw new Error(`site ${this.blocked}`);
        return this.fetcher.fetch(url, init);
      },
    };
  }

  /** One spaced GET as job-hunter. The caller has checked robots.txt. */
  async request(url: string): Promise<SiteResponse> {
    if (this.blocked) return { kind: "skipped" };
    await this.takeTurn();
    // Another reader may have been blocked while this one waited.
    if (this.blocked) return { kind: "skipped" };
    let res: FetchResponse;
    try {
      res = await this.fetcher.fetch(url, { headers: HEADERS });
    } catch (error) {
      return { kind: "failed", reason: errorMessage(error) };
    }
    const block = blockNote(res);
    if (block) {
      this.blocked = block;
      if (asksToBackOff(res.statusCode)) this.backOff = true;
      return { kind: "skipped" };
    }
    return { kind: "response", res };
  }

  /** Re-read a job page for the liveness check, when robots.txt allows it and the site hasn't had
   *  its span of re-checks this scan. */
  async recheck(url: URL): Promise<SiteResponse> {
    if (this.blocked) return { kind: "skipped" };
    const robots = await this.robots(url.origin);
    if (!robots.ok || !allows(robots.rules, url)) return { kind: "skipped" };
    if (this.rechecks >= this.requestsPerSpan) return { kind: "skipped" };
    this.rechecks += 1;
    return this.request(url.href);
  }

  /** Waits until this caller's request is due, one caller at a time. */
  private takeTurn(): Promise<void> {
    this.queue = this.queue.then(async () => {
      if (this.lastAt !== undefined) {
        // A `Crawl-delay` past the span leaves no room for the readers' requests at all; the single
        // careers-page GET still goes, after the span rather than hours later.
        const wait = this.lastAt + Math.min(this.delayMs, CRAWL_DELAY_SPAN_MS) - this.clock();
        if (wait > 0) await this.sleep(wait);
      }
      this.lastAt = this.clock();
    });
    return this.queue;
  }

  /** RFC 9309: a missing file (404/410 and other 4xx) allows everything, a redirect is followed even
   *  to another host, and an unreachable file (5xx, no answer) means the site isn't read. A 429 or
   *  a block isn't an answer about what may be read either. */
  private async readRobots(origin: string): Promise<RobotsRead> {
    await this.takeTurn();
    const unreachable = (reason: string): RobotsRead => ({
      ok: false,
      warning: `robots.txt unreachable (${reason}); site not read`,
      refused: false,
      unreachable: true,
    });
    let res: FetchResponse;
    try {
      res = await this.fetcher.fetch(`${origin}/robots.txt`, { headers: HEADERS });
    } catch (error) {
      return unreachable(errorMessage(error));
    }
    if (res.statusCode >= 500 && !asksToBackOff(res.statusCode)) {
      return unreachable(`unexpected status ${res.statusCode}`);
    }
    const isRobots = res.statusCode === 200 && ROBOTS_LINE.test(res.bodyText);
    const block = isRobots ? undefined : blockNote(res);
    if (block) {
      return {
        ok: false,
        warning: `robots.txt ${block}; site not read`,
        refused: !asksToBackOff(res.statusCode),
      };
    }
    if (res.statusCode >= 400 && res.statusCode < 500) return { ok: true, rules: ALLOW_ALL };
    if (res.statusCode < 200 || res.statusCode >= 300) {
      return unreachable(`unexpected status ${res.statusCode}`);
    }
    const rules = parseRobots(res.bodyText);
    this.delayMs = Math.max(DEFAULT_DELAY_MS, (rules.crawlDelaySec ?? 0) * 1_000);
    return { ok: true, rules };
  }
}

/** Every site a scan reads politely, by host. */
export class PoliteSites {
  private readonly sites = new Map<string, PoliteSite>();

  constructor(
    private readonly fetcher: Fetcher,
    private readonly pacing: PacingOptions = {},
  ) {}

  at(url: URL): PoliteSite {
    let site = this.sites.get(url.host);
    if (!site) {
      site = new PoliteSite(
        this.fetcher,
        this.pacing.sleep ?? defaultSleep,
        this.pacing.clock ?? Date.now,
      );
      this.sites.set(url.host, site);
    }
    return site;
  }

  /** Before a retry pass: ask again for each robots.txt that couldn't be reached. */
  async forgetUnreachable(): Promise<void> {
    await Promise.all([...this.sites.values()].map((site) => site.forgetUnreachable()));
  }

  /** The site at `url` if this scan has already dealt with it. */
  known(url: URL): PoliteSite | undefined {
    return this.sites.get(url.host);
  }
}

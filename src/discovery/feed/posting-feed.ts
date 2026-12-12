import { rowToPosting } from "@app/backend/postgres-mappers";
import { fetchFeed } from "@app/discovery/connectors/fetch-feed";
import { makePostingId } from "@app/discovery/posting-id";
import type { JobPosting, Warning } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
import { z } from "zod";

const SOURCE = "feed";

/** What the remote feed yields: postings to score locally, plus any non-fatal warnings. */
export type PostingFeedResult = { postings: JobPosting[]; warnings: Warning[] };

/**
 * The shared posting feed the local client reads in remote mode: the central worker's deduplicated
 * postings, fetched instead of crawling. Mirrors the `LeadSource`/connector contract — degrade to a
 * `Warning`, never throw.
 */
export interface PostingFeed {
  /**
   * The `source` stamped on this feed's postings, when they all share one. A scan uses it to keep
   * those postings alive when the feed fails to load (see `runSourcing`).
   */
  readonly source?: string;
  fetch(): Promise<PostingFeedResult>;
}

// PostgREST returns the selected `postings` columns as a JSON array. Lenient on unknown fields,
// strict on what we read; timestamps are ISO strings, `location`/`posted_at` may be null.
const FeedRow = z
  .object({
    id: z.string(),
    company: z.string(),
    title: z.string(),
    url: z.string(),
    source: z.string(),
    description: z.string(),
    location: z.string().nullish(),
    remote: z.boolean().nullish(),
    country: z.string().nullish(),
    company_id: z.string().nullish(),
    posted_at: z.string().nullish(),
    fetched_at: z.string(),
  })
  .passthrough();
const FeedRows = z.array(FeedRow);

const COLUMNS =
  "id,company,title,url,source,description,location,remote,country,company_id,posted_at,fetched_at";
/** Rows per request: Supabase's default PostgREST max-rows, so a page is never cut short. */
const DEFAULT_LIMIT = 1000;
/** Pages read at most, a guard against a runaway loop (the feed holds ~10k live postings). */
const MAX_PAGES = 100;

/**
 * Reads the shared feed from Supabase's PostgREST endpoint over the public `postings` table, sending
 * the anon key (read-only by RLS). Validates the rows, then maps them with the **same** `rowToPosting`
 * the worker's store round-trips through — so a posting's `id` is byte-identical whether it came from a
 * local crawl or the feed, keeping the client's saved scores / save-dismiss actions attached.
 */
export class HttpPostingFeed implements PostingFeed {
  constructor(
    private readonly opts: {
      fetcher: Fetcher;
      baseUrl: string;
      apiKey: string;
      /** Rows per page. */
      limit?: number;
      maxPages?: number;
    },
  ) {}

  /**
   * Every live posting, a page at a time (newest first, ties broken by id so pages don't overlap).
   * A page that fails fails the whole read: a partial feed would look like the missing postings
   * were gone.
   */
  async fetch(): Promise<PostingFeedResult> {
    const base = this.opts.baseUrl.replace(/\/+$/, "");
    const limit = this.opts.limit ?? DEFAULT_LIMIT;
    const maxPages = this.opts.maxPages ?? MAX_PAGES;
    const rows: z.infer<typeof FeedRows> = [];
    for (let page = 0; page < maxPages; page += 1) {
      const url =
        `${base}/rest/v1/postings?select=${COLUMNS}` +
        `&expired_at=is.null&order=fetched_at.desc,id.asc&limit=${limit}&offset=${page * limit}`;
      const result = await fetchFeed(this.opts.fetcher, url, FeedRows, {
        headers: { apikey: this.opts.apiKey, Authorization: `Bearer ${this.opts.apiKey}` },
      });
      if (!result.ok) {
        return { postings: [], warnings: [{ source: SOURCE, message: result.warning }] };
      }
      rows.push(...result.data);
      if (result.data.length < limit) break;
    }

    const postings = rows.map((r) =>
      rowToPosting({
        // Recomputed rather than trusted, so a feed written by an older scanner (older ids) still
        // lands on the same rows as this install's own scans.
        id: makePostingId({ source: r.source, title: r.title, url: r.url }),
        company: r.company,
        title: r.title,
        url: r.url,
        source: r.source,
        description: r.description,
        location: r.location ?? null,
        remote: r.remote ?? null,
        country: r.country ?? null,
        company_id: r.company_id ?? null,
        posted_at: r.posted_at ?? null,
        fetched_at: r.fetched_at,
      }),
    );
    return { postings, warnings: [] };
  }
}

/** Test double: returns a canned result. Construct with the postings (and optional warnings). */
export class FakePostingFeed implements PostingFeed {
  constructor(private readonly result: PostingFeedResult) {}
  async fetch(): Promise<PostingFeedResult> {
    return this.result;
  }
}

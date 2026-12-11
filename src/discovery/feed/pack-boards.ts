import {
  pagesLeftNote,
  SitemapJobsConnector,
  type SiteReadOptions,
} from "@app/discovery/connectors/sitemap-jobs";
import type { DescriptionCache } from "@app/discovery/description-cache";
import { errorMessage } from "@app/net/error-message";
import type { Fetcher } from "@app/net/fetcher";
import boards from "../sources/data/field-pack-boards.json";
import type { PostingFeed, PostingFeedResult } from "./posting-feed";

/**
 * A job board a field pack brings, read like a careers site through its sitemap and the
 * `JobPosting` data on each job page (`connectors/sitemap-jobs.ts`). A board is listed only after a
 * person has read its terms of use and found nothing against automated reading; `terms.republish`
 * records whether they also allow republishing, which the hosted scanner needs.
 */
export type PackBoard = {
  name: string;
  /** Where the board's job pages live: its host, and the directory job URLs must sit under. */
  url: string;
  /** The board's job sitemaps, read before robots.txt's `Sitemap:` lines. */
  sitemaps?: string[];
  /** Job pages fetched per scan; the rest wait for later scans. */
  maxJobPages: number;
  /** The terms read: where, when, and whether they allow republishing. `republish` is a record for
   *  people; no code reads it, and the hosted scanner reads no boards either way. */
  terms: { url: string; readOn: string; republish: boolean };
};

export type PackBoardList = { version: number; packs: Record<string, PackBoard[]> };

export const PACK_BOARDS: PackBoardList = boards;

/** The `source` of a pack board's postings: one per board, so one board failing never holds
 *  another's postings open. */
export function packBoardSource(packId: string, boardName: string): string {
  return `pack-board:${packId}:${words(boardName).join("-")}`;
}

/** Whether postings came from a pack board. The post-scan liveness re-check skips them: it would
 *  send unspaced requests to the board, and its sitemap read already shows what's still listed. */
export function isPackBoardSource(source: string): boolean {
  return source.startsWith("pack-board:");
}

/** Lowercase letter-and-digit words of `text`. */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Lowercase words of a URL's path after `prefix` (the board's job directory), the slug words a
 *  role keyword is matched against. */
function pathWords(url: URL, prefix: string): Set<string> {
  let path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // Keep the raw path.
  }
  return new Set(words(path));
}

/**
 * Whether a job URL's slug names one of the user's roles: every word of some role keyword appears in
 * the path. Boards list tens of thousands of jobs, so this picks the few worth fetching before any
 * job page is requested.
 */
export function slugMatchesRoles(url: URL, roleKeywords: readonly string[], prefix = "/"): boolean {
  const slug = pathWords(url, prefix);
  return roleKeywords.some((keyword) => {
    const wanted = words(keyword);
    return wanted.length > 0 && wanted.every((word) => slug.has(word));
  });
}

/** One pack board read as a posting feed: its postings carry `pack-board:<pack>:<board>` as their
 *  source. */
export class PackBoardFeed implements PostingFeed {
  readonly source: string;
  /** The board's job directory, left out of the words a role is matched against. */
  private readonly prefix: string;

  constructor(
    private readonly board: PackBoard,
    packId: string,
    private readonly roleKeywords: readonly string[],
    private readonly fetcher: Fetcher,
    private readonly descriptionCache?: DescriptionCache,
    private readonly reader = new SitemapJobsConnector(),
  ) {
    this.source = packBoardSource(packId, board.name);
    this.prefix = new URL(board.url).pathname;
  }

  async fetch(): Promise<PostingFeedResult> {
    const warning = (message: string) => ({
      postings: [],
      warnings: [{ source: this.board.name, message }],
    });
    // Without roles there's nothing to pick from the board's whole list: skip it rather than fetch
    // job pages at random.
    if (this.roleKeywords.length === 0) {
      return warning("not read: add role keywords to your profile to search this board");
    }
    const options: SiteReadOptions = {
      ...(this.board.sitemaps ? { sitemaps: this.board.sitemaps } : {}),
      acceptUrl: (url) => slugMatchesRoles(url, this.roleKeywords, this.prefix),
      maxJobPages: this.board.maxJobPages,
      source: this.source,
    };
    // No company name: on a board, each posting's hiringOrganization is the employer.
    const result = await this.reader
      .fetchPostings(
        { html: "", finalUrl: this.board.url },
        this.fetcher,
        this.descriptionCache ? { descriptionCache: this.descriptionCache } : {},
        options,
      )
      .catch((error: unknown) => ({
        ok: false as const,
        warning: errorMessage(error),
      }));
    if (!result.ok) return warning(result.warning);
    // Job pages left for later scans are routine on a board this size, not a failure: a warning
    // would hold every posting from it alive as if the board were down.
    const routine =
      result.pagesLeft !== undefined && result.partial === pagesLeftNote(result.pagesLeft);
    return {
      postings: result.postings,
      warnings:
        result.partial && !routine ? [{ source: this.board.name, message: result.partial }] : [],
    };
  }
}

export type PackBoardOptions = {
  /** The user's field-pack areas: only their packs' boards are read. */
  packs: ReadonlySet<string>;
  roleKeywords: readonly string[];
  fetcher: Fetcher;
  descriptionCache?: DescriptionCache;
  list?: PackBoardList;
};

/**
 * The job boards of the user's field-pack areas, for a local scan. The hosted scanner doesn't call
 * this: a board's listings are republished only once its terms are read and allow it, and none are
 * marked so yet.
 */
export function resolvePackBoards(opts: PackBoardOptions): PostingFeed[] {
  const list = opts.list ?? PACK_BOARDS;
  return Object.entries(list.packs).flatMap(([packId, packBoards]) =>
    opts.packs.has(packId)
      ? packBoards.map(
          (board) =>
            new PackBoardFeed(
              board,
              packId,
              opts.roleKeywords,
              opts.fetcher,
              opts.descriptionCache,
            ),
        )
      : [],
  );
}

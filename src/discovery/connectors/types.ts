import type { JobPosting } from "@app/domain/types";
import type { Fetcher } from "@app/net/fetcher";
import type { DescriptionCache } from "../description-cache";

/**
 * Outcome of a connector fetch. Distinguishing `ok: false` (the feed could not be
 * fetched/parsed/validated) from `ok: true` with an empty `postings` array (the board
 * genuinely has no open roles) is what lets the orchestrator record a `Warning` for a
 * real failure instead of silently treating a 5xx as "no jobs".
 */
export type ConnectorResult =
  /** `partial` says the list was cut short (e.g. a later page failed): the postings are real but
   *  some are missing, which the scan surfaces as a warning. */
  { ok: true; postings: JobPosting[]; partial?: string } | { ok: false; warning: string };

/**
 * A connector turns one ATS board into normalized postings. Implementations are a
 * pure `(rawFeed) → JobPosting[]` transform wrapped by a thin `fetcher.fetch` step and
 * never throw: any fetch/parse/validation failure resolves to `{ ok: false, warning }`,
 * which the orchestrator surfaces as a `Warning`.
 */
export interface AtsConnector {
  readonly source: string;
  fetchPostings(
    boardToken: string,
    fetcher: Fetcher,
    context?: ConnectorContext,
  ): Promise<ConnectorResult>;
}

/** Optional per-scan collaborators a connector may use. All are optional; connectors that don't
 *  need them ignore the argument. */
export type ConnectorContext = {
  /** Cached job descriptions (Workday reuses them instead of refetching unchanged jobs). */
  descriptionCache?: DescriptionCache;
  /** Clock for cache ages; defaults to `new Date()`. */
  now?: () => Date;
  /** The lead's company name, for connectors whose board token isn't one (Phenom's is a URL). */
  companyName?: string;
};

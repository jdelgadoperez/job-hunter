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
   *  some are missing, which the scan surfaces as a warning. `timedOut` says the scan's deadline cut
   *  the list itself (see `pastDeadline`), so discover reports the scan truncated and its liveness
   *  pass doesn't count the unread roles as missing. Job pages skipped at the deadline only add the
   *  `partial` note: every listed role is still posted. */
  | { ok: true; postings: JobPosting[]; partial?: string; timedOut?: true }
  | { ok: false; warning: string };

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
  /** True once the scan's time budget is spent (derived from `discover`'s `budgetMs`). Connectors
   *  that page through a list or fetch many job pages check it between requests: past it they stop
   *  and return what they have, with a `partial` warning. Unset means no budget. */
  pastDeadline?: () => boolean;
};

/** The `partial` note a connector adds when the scan's time budget cut its crawl short. */
export const DEADLINE_NOTE = "stopped at the scan's time budget";

/** Join `partial` notes into one warning (`undefined` when there are none). */
export function joinPartial(...notes: (string | undefined)[]): string | undefined {
  const present = notes.filter((note): note is string => Boolean(note));
  return present.length > 0 ? present.join("; ") : undefined;
}

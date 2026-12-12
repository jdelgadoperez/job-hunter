// The Matches tab's filters, sort and search, kept in the URL hash (`#matches?min=60&q=go`) so a
// reload, a bookmark or a shared link opens the same view, and in localStorage so coming back to
// the tab from another one restores it. Only values that differ from the defaults are written.

import type { MatchSort } from "./api";
import { SCORE_THRESHOLDS } from "./components/ui";

export const MATCH_SORTS = ["score", "posted", "company"] as const satisfies readonly MatchSort[];

export type MatchView = {
  minScore: number;
  search?: string;
  sort: MatchSort;
  remoteOnly: boolean;
  country?: string;
  includeExpired: boolean;
  includeDismissed: boolean;
  includeApplied: boolean;
  onlyApplied: boolean;
  hideUnlicensed: boolean;
};

export const DEFAULT_MATCH_VIEW: MatchView = {
  minScore: SCORE_THRESHOLDS.relevant,
  sort: "score",
  remoteOnly: false,
  includeExpired: false,
  includeDismissed: false,
  includeApplied: false,
  onlyApplied: false,
  hideUnlicensed: false,
};

/** URL parameter for each on/off filter. */
const FLAGS = {
  remoteOnly: "remote",
  includeExpired: "expired",
  includeDismissed: "dismissed",
  includeApplied: "applied",
  onlyApplied: "onlyApplied",
  hideUnlicensed: "licensedOnly",
} as const satisfies Partial<Record<keyof MatchView, string>>;

const STORAGE_KEY = "job-hunter:matches-view";

/** Read a view from a query string; anything missing or malformed takes its default. */
export function viewFromQuery(query: string): MatchView {
  const params = new URLSearchParams(query);
  const view: MatchView = { ...DEFAULT_MATCH_VIEW };
  const min = Number(params.get("min"));
  if (params.has("min") && Number.isInteger(min) && min >= 0 && min <= 100) view.minScore = min;
  const search = params.get("q")?.trim();
  if (search) view.search = search;
  const sort = MATCH_SORTS.find((s) => s === params.get("sort"));
  if (sort) view.sort = sort;
  const country = params.get("country")?.trim();
  if (country) view.country = country;
  for (const [key, param] of Object.entries(FLAGS) as [keyof typeof FLAGS, string][]) {
    view[key] = params.get(param) === "1";
  }
  return view;
}

/** The query string for a view, with only its non-default values. */
export function viewToQuery(view: MatchView): string {
  const params = new URLSearchParams();
  if (view.minScore !== DEFAULT_MATCH_VIEW.minScore) params.set("min", String(view.minScore));
  if (view.search) params.set("q", view.search);
  if (view.sort !== DEFAULT_MATCH_VIEW.sort) params.set("sort", view.sort);
  if (view.country) params.set("country", view.country);
  for (const [key, param] of Object.entries(FLAGS) as [keyof typeof FLAGS, string][]) {
    if (view[key]) params.set(param, "1");
  }
  return params.toString();
}

const MATCHES_HASH = /^#\/?matches(\?|$)/i;

/** The query part of the hash while the Matches tab is open (`#matches?min=60` → `min=60`), or
 *  undefined when another tab is open or the hash has no query. */
function hashQuery(): string | undefined {
  const hash = window.location.hash;
  if (!MATCHES_HASH.test(hash)) return undefined;
  const at = hash.indexOf("?");
  return at === -1 ? undefined : hash.slice(at + 1);
}

/** The view the URL asks for, if the Matches tab is open with filters in its hash. */
export function matchViewFromUrl(): MatchView | undefined {
  const query = hashQuery();
  return query === undefined ? undefined : viewFromQuery(query);
}

/** The view to open with: the URL's, else the last one used, else the defaults. */
export function initialMatchView(): MatchView {
  const fromUrl = matchViewFromUrl();
  if (fromUrl !== undefined) return fromUrl;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored !== null) return viewFromQuery(stored);
  } catch {
    // Storage can be unavailable (private mode, blocked); the defaults are fine then.
  }
  return { ...DEFAULT_MATCH_VIEW };
}

/**
 * Put a view in the URL (replacing the history entry, so each filter tweak isn't a Back step) and
 * remember it. Leaves the URL alone if the user has already moved to another tab.
 */
export function saveMatchView(view: MatchView): void {
  const query = viewToQuery(view);
  if (MATCHES_HASH.test(window.location.hash)) {
    const next = `#matches${query ? `?${query}` : ""}`;
    if (window.location.hash !== next) window.history.replaceState(null, "", next);
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, query);
  } catch {
    // See initialMatchView.
  }
}

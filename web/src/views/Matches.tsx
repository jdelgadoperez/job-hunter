import {
  Ban,
  Check,
  Globe,
  type LucideIcon,
  MessageSquareText,
  RotateCcw,
  Search,
  Star,
  TrendingUp,
  Users,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { MatchSort, ScoredPosting } from "../api";
import { type CompanyLink, companyDisplayName, companyLinks } from "../company-links";
import { Button, Empty, ErrorNote, Loading, PageHeader, Pill, ScorePill } from "../components/ui";
import { formatAbsoluteTime, formatCount, formatRelativeTime } from "../format";
import {
  INPUT_DEBOUNCE_MS,
  useDebounced,
  useLatestScan,
  useMatchAction,
  useMatchCount,
  useMatches,
  useProfile,
} from "../hooks";
import {
  DEFAULT_MATCH_VIEW,
  initialMatchView,
  type MatchView,
  matchViewFromUrl,
  saveMatchView,
  viewToQuery,
} from "../match-view";

// Semantic glyphs for each research link. lucide dropped brand marks, so these are generic icons
// (people/reviews/funding/site) — the aria-label + title carry the actual meaning.
const LINK_ICONS: Record<CompanyLink["key"], LucideIcon> = {
  website: Globe,
  // Not Star: that's the Save button's icon, right next to these links.
  glassdoor: MessageSquareText,
  linkedin: Users,
  crunchbase: TrendingUp,
};

function CompanyLinksRow({ posting }: { posting: ScoredPosting["posting"] }) {
  // Use the normalized name (what the links actually search) in the label, not the raw
  // `posting.company` slug, so the tooltip/screen-reader text matches the visible company name.
  const displayName = companyDisplayName(posting.company);
  return (
    <div className="flex items-center gap-0.5">
      {companyLinks(posting).map((link) => {
        const Icon = LINK_ICONS[link.key];
        const title = `${link.label} — search for ${displayName}`;
        return (
          <a
            key={link.key}
            href={link.href}
            target="_blank"
            rel="noreferrer"
            aria-label={title}
            title={title}
            className="flex h-8 w-8 items-center justify-center rounded-md text-faint transition-colors hover:bg-subtle hover:text-fg focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
          >
            <Icon size={15} strokeWidth={1.75} aria-hidden="true" />
          </a>
        );
      })}
    </div>
  );
}

const SORT_OPTIONS: readonly (readonly [MatchSort, string])[] = [
  ["score", "Best match"],
  ["posted", "Newest posted"],
  ["company", "Company A–Z"],
];

// Wrapped in memo so an optimistic save/dismiss/apply mutation on one card only re-renders that
// card, not the whole list — React.memo compares incoming props, and only the touched posting's
// `action`/`result` identity changes after a mutation.
const MatchCard = memo(function MatchCard({
  posting,
  result,
  action,
  expired,
  license,
  countryFilterActive,
}: ScoredPosting & { countryFilterActive: boolean }) {
  const setAction = useMatchAction();
  // Row actions sit at 32px so a row stays compact; the toolbar keeps the 36px controls.
  const rowButton = "h-8 px-2";
  const pending = setAction.isPending;
  const saved = action === "saved";
  // `action` is a single-value field (saved | dismissed | applied — see repository.ts's
  // user_actions table), so marking a saved posting applied silently replaces "saved" with no way
  // back short of re-saving. Un-applying doesn't restore it either. Arm a confirm step only for
  // that specific transition — applying an unsaved posting (the common path) stays a single click.
  const [confirmingApply, setConfirmingApply] = useState(false);
  // When the user is filtering by country, flag postings whose country couldn't be parsed — they're
  // kept in the results (we never silently drop unknowns) but the user should know why they appear.
  const showUnknownCountry = countryFilterActive && posting.country === undefined;
  const posted = formatRelativeTime(posting.postedAt);

  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 px-5 py-4 transition-colors hover:bg-raised">
      {/* An expired card dims only its score and title: dimming the whole card took the smaller
          text below the contrast minimum. The "expired" pill carries the meaning. */}
      <div className={expired ? "opacity-60" : undefined}>
        <ScorePill score={result.score} />
      </div>
      <div className="min-w-0">
        <a
          href={posting.url}
          target="_blank"
          rel="noreferrer"
          className={`text-[15px] font-medium text-link hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30 rounded-sm ${expired ? "opacity-60" : ""}`}
        >
          {posting.title}
        </a>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
          <span>
            {companyDisplayName(posting.company)}
            {posting.location ? ` · ${posting.location}` : ""}
            {posted ? (
              <>
                {" · "}
                <time
                  dateTime={posting.postedAt}
                  title={formatAbsoluteTime(posting.postedAt) ?? undefined}
                >
                  Posted {posted}
                </time>
              </>
            ) : null}
          </span>
          {posting.remote ? <Pill tone="accent">Remote</Pill> : null}
          {showUnknownCountry ? (
            <Pill title="The location couldn't be matched to a country, so this role is shown for every country filter.">
              Unknown location
            </Pill>
          ) : null}
          {license?.status === "unmet" ? (
            <Pill
              tone="warning"
              title="The posting asks for a license in a place your Licenses (Skills page) don't cover."
            >
              Needs {license.description}
            </Pill>
          ) : null}
          {expired ? (
            <span role="note" aria-label="This role has expired">
              <Pill tone="warning">
                <span aria-hidden="true">⊘&nbsp;</span>expired
              </Pill>
            </span>
          ) : null}
        </div>
        {result.rationale ? (
          <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-fg">{result.rationale}</p>
        ) : null}
        <div className="mt-2 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          {result.matchedSkills.length > 0 || result.missingSkills.length > 0 ? (
            <dl className="min-w-0 space-y-0.5 text-xs leading-relaxed">
              {result.matchedSkills.length > 0 ? (
                <div className="flex gap-1.5">
                  <dt className="flex-none font-medium text-success">Matched:</dt>
                  <dd className="text-muted">{result.matchedSkills.join(", ")}</dd>
                </div>
              ) : null}
              {result.missingSkills.length > 0 ? (
                <div className="flex gap-1.5">
                  <dt className="flex-none font-medium text-warning">Missing:</dt>
                  <dd className="text-faint">{result.missingSkills.join(", ")}</dd>
                </div>
              ) : null}
            </dl>
          ) : (
            <span />
          )}

          <div className="-mr-2 -mb-1 flex flex-wrap items-center gap-0.5">
            <Button
              variant="ghost"
              disabled={pending}
              aria-pressed={saved}
              onClick={() => setAction.mutate({ id: posting.id, action: saved ? null : "saved" })}
              className={`${rowButton} ${saved ? "text-accent-ink" : ""}`}
            >
              <Star
                size={15}
                strokeWidth={1.75}
                aria-hidden="true"
                className={saved ? "fill-current" : ""}
              />
              {saved ? "Saved" : "Save"}
            </Button>
            {confirmingApply ? (
              <span className="flex items-center gap-1 text-sm">
                <span className="px-1 text-muted">This will replace Saved.</span>
                <Button
                  variant="ghost"
                  disabled={pending}
                  onClick={() => {
                    setConfirmingApply(false);
                    setAction.mutate({ id: posting.id, action: "applied" });
                  }}
                  className="text-danger"
                >
                  Confirm
                </Button>
                <Button variant="ghost" onClick={() => setConfirmingApply(false)}>
                  Cancel
                </Button>
              </span>
            ) : (
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() => {
                  if (action === "applied") {
                    setAction.mutate({ id: posting.id, action: null });
                  } else if (saved) {
                    setConfirmingApply(true);
                  } else {
                    setAction.mutate({ id: posting.id, action: "applied" });
                  }
                }}
                className={`${rowButton} ${action === "applied" ? "text-success" : ""}`}
              >
                <Check size={15} strokeWidth={1.75} aria-hidden="true" />
                {action === "applied" ? "Applied" : "Mark applied"}
              </Button>
            )}
            {action === "dismissed" ? (
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() => setAction.mutate({ id: posting.id, action: null })}
                className={rowButton}
              >
                <RotateCcw size={15} strokeWidth={1.75} aria-hidden="true" />
                Undismiss
              </Button>
            ) : (
              <Button
                variant="ghost"
                disabled={pending}
                onClick={() => setAction.mutate({ id: posting.id, action: "dismissed" })}
                className={rowButton}
              >
                <Ban size={15} strokeWidth={1.75} aria-hidden="true" />
                Dismiss
              </Button>
            )}
            <span aria-hidden="true" className="mx-1 h-4 w-px bg-border" />
            <CompanyLinksRow posting={posting} />
          </div>
        </div>
      </div>
    </li>
  );
});

export function Matches() {
  // Default to the "relevant" floor so the list leads with genuinely relevant matches.
  // The slider's position updates live; the query follows once it stops moving, so dragging across
  // ten steps sends one request instead of ten (or twenty, with the Applied count).
  // Every filter starts from the URL (a reload, bookmark or shared link), else the last view used.
  const [initial] = useState(initialMatchView);
  const [minScoreInput, setMinScoreInput] = useState<number>(initial.minScore);
  const [minScore, setMinScore] = useState<number>(initial.minScore);
  const settledMinScore = useDebounced(minScoreInput, INPUT_DEBOUNCE_MS);
  useEffect(() => setMinScore(settledMinScore), [settledMinScore]);
  const [sort, setSort] = useState<MatchSort>(initial.sort);
  const [includeExpired, setIncludeExpired] = useState(initial.includeExpired);
  const [includeDismissed, setIncludeDismissed] = useState(initial.includeDismissed);
  const [remoteOnly, setRemoteOnly] = useState(initial.remoteOnly);
  const [country, setCountry] = useState<string | undefined>(initial.country);
  const [includeApplied, setIncludeApplied] = useState(initial.includeApplied);
  const [onlyApplied, setOnlyApplied] = useState(initial.onlyApplied);
  const [hideUnlicensed, setHideUnlicensed] = useState(initial.hideUnlicensed);
  // The license filter only makes sense once the user has listed their licenses.
  const hasCredentials = (useProfile().data?.credentials?.length ?? 0) > 0;
  // The controlled input value (updates per keystroke) vs the term that drives the query. The query
  // follows once typing pauses, like the Applications search; Enter or blur applies it at once.
  const [searchInput, setSearchInput] = useState(initial.search ?? "");
  const [search, setSearch] = useState<string | undefined>(initial.search);
  const settledSearch = useDebounced(searchInput, INPUT_DEBOUNCE_MS);
  useEffect(() => setSearch(settledSearch.trim() || undefined), [settledSearch]);
  const commitSearch = () => setSearch(searchInput.trim() || undefined);
  // Set every filter at once: from a link, or back to the defaults ("Clear filters", which mirrors
  // the initial mount, so minScore goes back to the "relevant" floor, not 0). Both the slider and
  // the query value change, so the new query goes out once, not twice.
  function applyView(next: MatchView) {
    setMinScoreInput(next.minScore);
    setMinScore(next.minScore);
    setSort(next.sort);
    setIncludeExpired(next.includeExpired);
    setIncludeDismissed(next.includeDismissed);
    setRemoteOnly(next.remoteOnly);
    setCountry(next.country);
    setIncludeApplied(next.includeApplied);
    setOnlyApplied(next.onlyApplied);
    setHideUnlicensed(next.hideUnlicensed);
    setSearchInput(next.search ?? "");
    setSearch(next.search);
  }
  const clearFilters = () => applyView(DEFAULT_MATCH_VIEW);
  // In the Applied view (onlyApplied) the include*/expired flags are meaningless — the server shows
  // exactly the applied set (expired included) — so we send only the filters that still apply. This
  // avoids leaking a stale includeApplied into a later normal query.
  //
  // A filter can select 12,000+ matches (minScore=0 on a large DB), so the server sends them a page
  // at a time and "Show more" fetches the next page. A changed filter is a new query, which starts
  // again from the first page.
  const matches = useMatches(
    minScore,
    onlyApplied
      ? { remoteOnly, country, onlyApplied: true, search, hideUnlicensed }
      : {
          includeExpired,
          includeDismissed,
          remoteOnly,
          country,
          includeApplied,
          search,
          hideUnlicensed,
        },
    sort,
  );
  // The committed view goes into the URL and storage, so a reload or a shared link reopens it.
  const view: MatchView = useMemo(
    () => ({
      minScore,
      search,
      sort,
      remoteOnly,
      country,
      includeExpired,
      includeDismissed,
      includeApplied,
      onlyApplied,
      hideUnlicensed,
    }),
    [
      minScore,
      search,
      sort,
      remoteOnly,
      country,
      includeExpired,
      includeDismissed,
      includeApplied,
      onlyApplied,
      hideUnlicensed,
    ],
  );
  useEffect(() => saveMatchView(view), [view]);
  // The view stays mounted while other tabs are open, so a hash change has to be followed too: a
  // pasted or bookmarked `#matches?…` link switches to its filters, and coming back to plain
  // `#matches` puts the current filters back in the URL.
  const viewRef = useRef(view);
  viewRef.current = view;
  const applyViewRef = useRef(applyView);
  applyViewRef.current = applyView;
  useEffect(() => {
    const onHashChange = () => {
      const fromUrl = matchViewFromUrl();
      if (fromUrl === undefined) saveMatchView(viewRef.current);
      else if (viewToQuery(fromUrl) !== viewToQuery(viewRef.current)) {
        applyViewRef.current(fromUrl);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Applied count for the badge. It must agree with what the Applied view actually shows, so it
  // carries the SAME non-action filters as the main query (minScore, remoteOnly, country, search,
  // license) plus onlyApplied. It asks only for the total, so no matches are sent for it.
  const appliedCountSource = useMatchCount(minScore, {
    remoteOnly,
    country,
    onlyApplied: true,
    search,
    hideUnlicensed,
  });
  // No number while that query is failing: "Applied 0" would read as a fact.
  const appliedCount = appliedCountSource.isError ? null : (appliedCountSource.data ?? null);

  // Whether any filter differs from its default, which is when "Clear filters" has something to do.
  const filtersAreActive =
    minScore !== DEFAULT_MATCH_VIEW.minScore ||
    sort !== DEFAULT_MATCH_VIEW.sort ||
    includeExpired ||
    includeDismissed ||
    remoteOnly ||
    hideUnlicensed ||
    includeApplied ||
    onlyApplied ||
    country !== undefined ||
    search !== undefined;

  // The first page of every response is what describes the whole filtered set.
  const firstPage = matches.data?.pages[0];

  // Country dropdown options come from the main query rather than a separate fetch. Selecting a
  // country narrows the main query (and thus the countries present in it), so we accumulate every
  // country we've ever seen into a persistent superset — otherwise the dropdown would collapse to
  // just the selected country and the user couldn't switch directly to another.
  const seenCountries = useRef(new Set<string>());
  const countryOptions = useMemo(() => {
    // The server lists every country in the whole result, not just the page shown.
    for (const c of firstPage?.countries ?? []) seenCountries.current.add(c);
    if (country) seenCountries.current.add(country);
    return [...seenCountries.current].sort();
    // firstPage identity changes whenever the result set changes, which is exactly when a new
    // country could appear; recomputing then keeps the superset current.
  }, [firstPage, country]);

  // A posting can move between pages while they load (an action, a finished scan), so keep each one
  // once.
  const visibleMatches = useMemo(() => {
    const seen = new Set<string>();
    return (matches.data?.pages ?? [])
      .flatMap((page) => page.items)
      .filter((m) => !seen.has(m.posting.id) && seen.add(m.posting.id));
  }, [matches.data]);
  const total = firstPage?.total ?? 0;
  const hasMore = matches.hasNextPage;

  // When filtering by country, the server also returns postings whose location couldn't be parsed
  // (so they're never silently dropped — see repository.ts's listScoredPostings). Individually those
  // are flagged with the "Unknown location" badge (see showUnknownCountry above), but the aggregate
  // "Showing N matches" figure looked like N confirmed hits without that same caveat. Count them here
  // so the summary line can call that out too.
  const unknownCountryCount = country !== undefined ? (firstPage?.unknownLocation ?? 0) : 0;

  const latestScan = useLatestScan();
  const neverScanned = latestScan.isSuccess && latestScan.data === null;

  const checkLabel =
    "flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm text-muted hover:text-fg";

  return (
    <section className="space-y-5">
      <PageHeader title="Matches" description="Open roles ranked against your resume." />
      <div className="rounded-lg border border-border bg-surface">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 p-3">
          <div className="relative">
            <Search
              size={15}
              strokeWidth={1.75}
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
            />
            <input
              type="text"
              aria-label="Search matches"
              placeholder="Search title, company, location…"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitSearch();
              }}
              onBlur={commitSearch}
              className="select w-64 max-w-full pl-9"
            />
          </div>
          <div className="flex h-9 items-center gap-3 px-1">
            <label htmlFor="minScore" className="num text-sm whitespace-nowrap text-muted">
              Minimum score: <span className="font-semibold text-fg">{minScoreInput}</span>
            </label>
            <input
              id="minScore"
              type="range"
              min={0}
              max={100}
              step={5}
              value={minScoreInput}
              onChange={(e) => setMinScoreInput(Number(e.target.value))}
              className="control w-32"
            />
          </div>
          <label className="flex items-center gap-2 text-sm text-muted">
            Sort:{" "}
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as MatchSort)}
              className="select"
            >
              {SORT_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {countryOptions.length > 0 && (
            <label className="flex items-center gap-2 text-sm text-muted">
              Country:{" "}
              <select
                value={country ?? ""}
                onChange={(e) => setCountry(e.target.value || undefined)}
                className="select"
              >
                <option value="">All countries</option>
                {countryOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="ml-auto flex items-center gap-2">
            {filtersAreActive ? (
              <Button variant="ghost" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : null}
            <Button
              variant="toggle"
              pressed={onlyApplied}
              onClick={() => setOnlyApplied((v) => !v)}
            >
              Applied{" "}
              {appliedCount === null ? null : (
                <span className="num text-faint">{formatCount(appliedCount)}</span>
              )}
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 border-t border-rule px-3 py-1">
          <label className={checkLabel}>
            <input
              type="checkbox"
              className="control"
              checked={remoteOnly}
              onChange={(e) => setRemoteOnly(e.target.checked)}
            />
            Remote only
          </label>
          {hasCredentials || hideUnlicensed ? (
            <label className={checkLabel}>
              <input
                type="checkbox"
                className="control"
                checked={hideUnlicensed}
                onChange={(e) => setHideUnlicensed(e.target.checked)}
              />
              Hide roles I'm not licensed for
            </label>
          ) : null}
          {/* Show expired / Show dismissed are no-ops in the Applied view (it shows exactly the applied
            set, expired included), so hide them there. Remote/Country still narrow the applied set. */}
          {!onlyApplied ? (
            <>
              <label className={checkLabel}>
                <input
                  type="checkbox"
                  className="control"
                  checked={includeExpired}
                  onChange={(e) => setIncludeExpired(e.target.checked)}
                />
                Show expired
              </label>
              <label className={checkLabel}>
                <input
                  type="checkbox"
                  className="control"
                  checked={includeDismissed}
                  onChange={(e) => setIncludeDismissed(e.target.checked)}
                />
                Show dismissed
              </label>
              <label className={checkLabel}>
                <input
                  type="checkbox"
                  className="control"
                  checked={includeApplied}
                  onChange={(e) => setIncludeApplied(e.target.checked)}
                />
                Show applied
              </label>
            </>
          ) : null}
        </div>
      </div>

      {matches.data && total > 0 && !matches.isError ? (
        <p className="num text-sm text-muted">
          Showing{" "}
          <span className="font-semibold text-fg">
            {hasMore
              ? `${formatCount(visibleMatches.length)} of ${formatCount(total)}`
              : formatCount(total)}
          </span>{" "}
          {total === 1 ? "match" : "matches"}
          {filtersAreActive ? " at the current filters" : ""}
          {unknownCountryCount > 0
            ? ` (${formatCount(unknownCountryCount)} with unknown location)`
            : ""}
        </p>
      ) : null}

      {matches.isError && matches.data ? (
        // A failed refresh keeps the list it already has: say so, and offer a retry.
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-md bg-pill-negative-bg px-3 py-2 text-sm text-pill-negative-ink"
        >
          <span>Couldn't refresh matches, showing the last results.</span>
          <Button variant="ghost" onClick={() => void matches.refetch()}>
            Retry
          </Button>
        </div>
      ) : null}

      {matches.isPending ? (
        <Loading label="Loading matches…" />
      ) : !matches.data ? (
        <div className="space-y-2">
          <ErrorNote error={matches.error} />
          <Button variant="secondary" onClick={() => void matches.refetch()}>
            Retry
          </Button>
        </div>
      ) : total === 0 ? (
        <Empty>
          {neverScanned ? (
            <>
              No scan yet.{" "}
              <a href="#home" className="text-link underline">
                Run your first scan
              </a>{" "}
              from Home.
            </>
          ) : filtersAreActive ? (
            "No matches at these filters. Try lowering the minimum score or clearing filters."
          ) : (
            "No matches at the default filters. Lower the minimum score, or show expired or dismissed roles."
          )}
        </Empty>
      ) : (
        <>
          {/* While a filter change loads, the previous list stays up, faded, until the new one lands. */}
          <ul
            aria-busy={matches.isPlaceholderData}
            className={`divide-y divide-rule overflow-hidden rounded-lg border border-border bg-surface transition-opacity ${matches.isPlaceholderData ? "opacity-60" : ""}`}
          >
            {visibleMatches.map((m) => (
              <MatchCard
                key={m.posting.id}
                posting={m.posting}
                result={m.result}
                action={m.action}
                expired={m.expired}
                license={m.license}
                countryFilterActive={country !== undefined}
              />
            ))}
          </ul>
          {hasMore ? (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                disabled={matches.isFetchingNextPage}
                onClick={() => void matches.fetchNextPage()}
              >
                Show more ({formatCount(total - visibleMatches.length)} remaining)
              </Button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

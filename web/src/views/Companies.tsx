import { useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import type { CompanyOverview, NeedsAttentionEntry } from "../api";
import {
  Button,
  Card,
  CardHeader,
  ConfirmButton,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  Pill,
} from "../components/ui";
import { BROWSER_INSTALL_COMMAND, explainFailure, summarizeFailure } from "../failure-message";
import { formatAbsoluteTime, formatCount, formatRelativeTime } from "../format";
import {
  useAddCompany,
  useAllCompanies,
  useNeedsAttention,
  useRemoveCompany,
  useRetryFailedScan,
  useScanStatus,
} from "../hooks";
import { BoardsToCheck } from "./BoardsToCheck";
import { JobBoardFeeds } from "./JobBoardFeeds";

type CompanyEntry = { careersUrl: string; name?: string };

/** The label a company is shown under — and what we sort by. */
const label = (c: CompanyEntry) => c.name ?? c.careersUrl;

/** A careers URL without its scheme, for compact display under a company's name. */
const shortUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "");

/** How each scan method reads to a person. Unknown sources fall back to the raw value. */
const METHOD_LABEL: Record<string, string> = {
  ashby: "Ashby",
  bamboohr: "BambooHR",
  breezy: "Breezy",
  browser: "Web page",
  greenhouse: "Greenhouse",
  lever: "Lever",
  manual: "Not scanned",
  phenom: "Phenom",
  recruitee: "Recruitee",
  rippling: "Rippling",
  sitemap: "Site job pages",
  smartrecruiters: "SmartRecruiters",
  ukg: "UKG",
  workable: "Workable",
  workday: "Workday",
};
const methodLabel = (method: string) => METHOD_LABEL[method] ?? method;

const FILTERS = ["All", "Tracked", "Failing", "Not scanned"] as const;
type Filter = (typeof FILTERS)[number];

const FILTER_TEST: Record<Filter, (c: CompanyOverview) => boolean> = {
  All: () => true,
  Tracked: (c) => c.tracked,
  Failing: (c) => c.failure !== null,
  "Not scanned": (c) => c.method === "manual",
};

/** Rows rendered per page of the All companies table — the directory runs to thousands. */
const PAGE_SIZE = 100;

/** Failing companies at or over this many failures in a row stop being auto-retried within a scan
 *  (the server's needs-attention threshold); the Rescan button retries exactly those. */
const NEEDS_ATTENTION_SCANS = 5;

/** A count in the page header that jumps the table to the matching filter. */
function FilterLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-sm underline decoration-rule underline-offset-2 hover:text-fg hover:decoration-current focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
    >
      {children}
    </button>
  );
}

/** @param active Whether this tab is the one currently visible. When `false` (e.g. the user has
 *  switched to another tab), status polling is suppressed while the view stays mounted and its
 *  cached data stays readable — see the "Keep every tab mounted" comment in App.tsx. */
export function Companies({ active = true }: { active?: boolean } = {}) {
  const all = useAllCompanies();
  const needsAttention = useNeedsAttention();
  const [filter, setFilter] = useState<Filter>("All");

  const qc = useQueryClient();
  const scanStatus = useScanStatus({ enabled: active });
  // A scan (including the Rescan button's retry scan) runs in the background; when it finishes, a
  // company may have recovered and been cleared from failed_leads, and every company's last-checked
  // time and open-role count has moved. Refresh both without a page reload. Keyed on finishedAt so
  // each completed scan re-runs.
  const finishedAt = scanStatus.data?.state === "done" ? scanStatus.data.finishedAt : null;
  useEffect(() => {
    if (finishedAt) {
      qc.invalidateQueries({ queryKey: ["companies", "needs-attention"] });
      qc.invalidateQueries({ queryKey: ["companies", "all"] });
    }
  }, [finishedAt, qc]);

  const repeatedlyFailing = needsAttention.data?.length ?? 0;

  // The header's one line about the data. Each count sets the table below to that filter, so the
  // numbers here and the table's counts are always the same numbers.
  const summary = all.data
    ? (() => {
        const total = all.data.length;
        const tracked = all.data.filter((c) => c.tracked).length;
        const failing = all.data.filter((c) => c.failure !== null).length;
        return (
          <>
            <FilterLink onClick={() => setFilter("All")}>
              {formatCount(total)} {total === 1 ? "company" : "companies"} known
            </FilterLink>
            {" · "}
            <FilterLink onClick={() => setFilter("Tracked")}>
              {formatCount(tracked)} tracked by you
            </FilterLink>
            {failing > 0 ? (
              <>
                {" · "}
                <FilterLink onClick={() => setFilter("Failing")}>
                  {formatCount(failing)} failing
                </FilterLink>
                {repeatedlyFailing > 0
                  ? ` (${formatCount(repeatedlyFailing)} for ${NEEDS_ATTENTION_SCANS}+ scans in a row)`
                  : null}
              </>
            ) : null}
          </>
        );
      })()
    : "The stillhiring.today directory plus the companies you track.";

  return (
    <section className="space-y-5">
      <PageHeader title="Companies" description={summary} />

      <TrackCompany />

      <AllCompanies
        query={all}
        needsAttention={needsAttention.data ?? []}
        filter={filter}
        onFilter={setFilter}
      />

      <section aria-labelledby="other-sources" className="space-y-3 pt-2">
        <div>
          <h2 id="other-sources" className="text-lg font-semibold text-fg">
            Other sources
          </h2>
          <p className="mt-1 text-sm text-muted">
            Boards job-hunter can't read, and job-board feeds you add yourself.
          </p>
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-2">
          <BoardsToCheck />
          <JobBoardFeeds />
        </div>
      </section>
    </section>
  );
}

/** One line to add a company by its careers-page URL. The tracked list itself is the table's
 *  Tracked filter, so nothing here grows as you add companies. */
function TrackCompany() {
  const addCompany = useAddCompany();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [urlError, setUrlError] = useState<string | null>(null);

  function add(e: FormEvent) {
    e.preventDefault();
    const careersUrl = url.trim();
    if (!careersUrl) return;
    // Mirror the server's protocol check client-side so an ftp:/mailto: URL fails fast with inline
    // feedback instead of a round-trip 400. (type="url" alone accepts those schemes.)
    if (!/^https?:\/\//i.test(careersUrl)) {
      setUrlError("Enter a URL starting with http:// or https://");
      return;
    }
    setUrlError(null);
    addCompany.mutate(
      { careersUrl, name: name.trim() || undefined },
      {
        onSuccess: () => {
          setUrl("");
          setName("");
        },
      },
    );
  }

  return (
    <Card className="py-4">
      <form onSubmit={add} className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <div className="min-w-0 flex-[0_1_auto]">
          <h2 className="text-base font-semibold text-fg">Track a company</h2>
          <p className="text-sm text-muted">Scanned alongside the public directory.</p>
        </div>
        <div className="flex min-w-0 flex-[999_1_28rem] flex-wrap gap-2">
          <input
            type="url"
            aria-label="Careers page URL"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="Careers page URL, e.g. https://boards.greenhouse.io/company"
            className="input mt-0 min-w-0 flex-[1_1_16rem]"
          />
          <input
            aria-label="Company name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name (optional)"
            className="input mt-0 w-44 flex-[0_1_11rem]"
          />
          <Button type="submit" disabled={addCompany.isPending || !url.trim()}>
            Add
          </Button>
        </div>
      </form>
      {urlError ? <p className="mt-2 text-sm text-danger">{urlError}</p> : null}
      {addCompany.isError ? (
        <div className="mt-2">
          <ErrorNote error={addCompany.error} />
        </div>
      ) : null}
    </Card>
  );
}

/**
 * Every company the engine knows about — the directory plus your tracked list — with how a scan
 * reads it, its open roles, when it was last checked and whether it is failing. Searchable and
 * filterable, rendered a page at a time.
 */
function AllCompanies({
  query,
  needsAttention,
  filter,
  onFilter,
}: {
  query: ReturnType<typeof useAllCompanies>;
  /** Companies failing NEEDS_ATTENTION_SCANS+ scans in a row: what Rescan retries. */
  needsAttention: NeedsAttentionEntry[];
  filter: Filter;
  onFilter: (filter: Filter) => void;
}) {
  const removeCompany = useRemoveCompany();
  const retryFailedScan = useRetryFailedScan();
  const [search, setSearch] = useState("");
  const [pages, setPages] = useState(1);
  // A new filter (from the tabs here or the header's counts) starts again at the first page.
  const [pagedFilter, setPagedFilter] = useState(filter);
  if (pagedFilter !== filter) {
    setPagedFilter(filter);
    setPages(1);
  }

  const rows = query.data ?? [];
  const needle = search.trim().toLowerCase();
  const counts = useMemo(() => {
    const out = {} as Record<Filter, number>;
    for (const f of FILTERS) out[f] = rows.filter(FILTER_TEST[f]).length;
    return out;
  }, [rows]);
  const filtered = useMemo(() => {
    const matches = rows.filter(
      (c) =>
        FILTER_TEST[filter](c) &&
        (needle === "" ||
          label(c).toLowerCase().includes(needle) ||
          c.careersUrl.toLowerCase().includes(needle)),
    );
    // The failing view leads with the longest-failing companies; the others stay alphabetical.
    // (Array#sort is stable, so ties keep the server's name order.)
    if (filter === "Failing") {
      matches.sort(
        (a, b) => (b.failure?.consecutiveFailures ?? 0) - (a.failure?.consecutiveFailures ?? 0),
      );
    }
    return matches;
  }, [rows, filter, needle]);
  const visible = filtered.slice(0, pages * PAGE_SIZE);
  // Your tracked companies can be untracked from their rows; directory companies are never removed.
  const showActions = filter === "Tracked";
  // Failures that are really one setup problem (the scan browser isn't installed) get one
  // actionable notice instead of the same reason repeated per company.
  const missingBrowserCount = rows.filter(
    (c) => c.failure && summarizeFailure(c.failure.message).missingBrowser,
  ).length;

  return (
    <Card flush>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5">
        <CardHeader
          title="All companies"
          meta={
            query.data
              ? filtered.length === rows.length
                ? formatCount(rows.length)
                : `${formatCount(filtered.length)} of ${formatCount(rows.length)}`
              : undefined
          }
        />
        <div className="flex flex-wrap items-center gap-2">
          <fieldset className="flex h-9 max-w-full min-w-0 items-center overflow-x-auto rounded-md bg-subtle p-0.5">
            <legend className="sr-only">Show</legend>
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => onFilter(f)}
                className={`flex h-8 flex-none items-center gap-1.5 whitespace-nowrap rounded-[5px] px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30 ${
                  filter === f
                    ? "bg-surface font-medium text-fg shadow-[0_0_0_1px_var(--color-border)]"
                    : "text-muted hover:text-fg"
                }`}
              >
                {f}
                {query.data ? (
                  <span className="num text-xs text-faint">{formatCount(counts[f])}</span>
                ) : null}
              </button>
            ))}
          </fieldset>
          <div className="relative">
            <Search
              size={15}
              strokeWidth={1.75}
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint"
            />
            <input
              type="search"
              aria-label="Search all companies"
              placeholder="Search companies…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPages(1);
              }}
              className="select w-56 pl-9"
            />
          </div>
        </div>
      </div>

      {missingBrowserCount > 0 ? (
        <div className="mx-5 mt-4 rounded-md bg-pill-warning-bg px-3 py-2.5 text-sm text-pill-warning-ink">
          <p>
            {formatCount(missingBrowserCount)}{" "}
            {missingBrowserCount === 1 ? "company is" : "companies are"} failing because the browser
            scans use to read careers pages isn't installed, usually after Playwright updates.
            Install it, then scan again:
          </p>
          <code className="mt-1.5 block font-mono text-xs [overflow-wrap:anywhere]">
            {BROWSER_INSTALL_COMMAND}
          </code>
        </div>
      ) : null}

      {filter === "Failing" && needsAttention.length > 0 ? (
        <div className="mx-5 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-md bg-subtle px-3 py-2.5 text-sm">
          <p className="min-w-0 flex-[1_1_20rem] text-muted">
            {formatCount(needsAttention.length)} of these have failed {NEEDS_ATTENTION_SCANS}+ scans
            in a row, so scans no longer retry them within a run. They're still scanned normally.
          </p>
          <Button
            variant="secondary"
            onClick={() => retryFailedScan.mutate()}
            disabled={retryFailedScan.isPending}
          >
            Rescan {formatCount(needsAttention.length)}
          </Button>
        </div>
      ) : null}

      {removeCompany.isError ? (
        <div className="mx-5 mt-4">
          <ErrorNote error={removeCompany.error} />
        </div>
      ) : null}

      <div className="mt-4">
        {query.isPending ? (
          <Loading label="Loading companies…" />
        ) : query.isError ? (
          <div className="px-5 pb-5">
            <ErrorNote error={query.error} />
          </div>
        ) : rows.length === 0 ? (
          <div className="px-5 pb-5">
            <Empty>No companies yet. Run a scan from the Home tab to load the directory.</Empty>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-5 pb-5">
            <Empty>
              {filter === "Tracked" && needle === ""
                ? "You aren't tracking any companies yet. Add one by its careers-page URL above."
                : "No companies match this filter."}
            </Empty>
          </div>
        ) : (
          <table className="w-full table-fixed text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th scope="col" className="h-9 px-5 font-normal">
                  Company
                </th>
                <th scope="col" className="hidden h-9 w-36 px-3 font-normal sm:table-cell">
                  Scanned via
                </th>
                <th scope="col" className="h-9 w-24 px-3 text-right font-normal">
                  Open roles
                </th>
                <th
                  scope="col"
                  className="hidden h-9 w-36 px-3 text-right font-normal md:table-cell"
                >
                  Last checked
                </th>
                <th scope="col" className="hidden h-9 w-44 px-5 font-normal sm:table-cell">
                  Status
                </th>
                {showActions ? (
                  <th scope="col" className="h-9 w-44 px-5 font-normal">
                    <span className="sr-only">Actions</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule border-t border-rule">
              {visible.map((c) => (
                <CompanyRow
                  key={c.careersUrl}
                  company={c}
                  action={
                    !showActions ? undefined : c.tracked ? (
                      <ConfirmButton
                        label="Remove"
                        confirmLabel="Confirm"
                        onConfirm={() => removeCompany.mutate(c.careersUrl)}
                        pending={
                          removeCompany.isPending && removeCompany.variables === c.careersUrl
                        }
                      />
                    ) : null
                  }
                />
              ))}
            </tbody>
          </table>
        )}
        {filtered.length > visible.length ? (
          <div className="flex justify-center border-t border-rule px-5 py-3">
            <Button variant="ghost" onClick={() => setPages((n) => n + 1)}>
              Show more ({formatCount(filtered.length - visible.length)} remaining)
            </Button>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function CompanyStatus({ company }: { company: CompanyOverview }) {
  if (company.failure) {
    return (
      <Pill tone="negative" title={summarizeFailure(company.failure.message).summary}>
        Failing · {company.failure.consecutiveFailures}{" "}
        {company.failure.consecutiveFailures === 1 ? "scan" : "scans"}
      </Pill>
    );
  }
  if (company.method === "manual") return <Pill>Review manually</Pill>;
  if (company.lastCheckedAt === null) return <span className="text-faint">Not checked yet</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-muted">
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-success" />
      OK
    </span>
  );
}

function CompanyRow({
  company,
  action,
}: {
  company: CompanyOverview;
  /** Row controls (untracking a tracked company); when set, the row gets an actions cell. */
  action?: ReactNode;
}) {
  const checked = formatRelativeTime(company.lastCheckedAt);
  return (
    <tr className="transition-colors hover:bg-raised">
      <td className="px-5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <a
            href={company.careersUrl}
            target="_blank"
            rel="noreferrer"
            className="truncate font-medium text-fg hover:underline"
          >
            {label(company)}
          </a>
          {company.tracked ? <Pill tone="accent">Tracked</Pill> : null}
        </div>
        <p className="truncate text-xs text-faint">{shortUrl(company.careersUrl)}</p>
        {company.failure ? (
          <p
            className="mt-0.5 text-xs text-muted [overflow-wrap:anywhere]"
            title={company.failure.message}
          >
            {explainFailure(company.failure.message, company.method)}
          </p>
        ) : null}
        {/* Phone: the columns that fold away move to a second line, never dropped. */}
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted sm:hidden">
          <span>{methodLabel(company.method)}</span>
          {checked ? <span>· {checked}</span> : null}
          <CompanyStatus company={company} />
        </div>
      </td>
      <td className="hidden px-3 py-2.5 text-muted sm:table-cell">{methodLabel(company.method)}</td>
      <td className="num px-3 py-2.5 text-right">
        {company.method === "manual" || company.lastCheckedAt === null ? (
          <span className="text-faint">—</span>
        ) : (
          <span className={company.openPostings > 0 ? "text-fg" : "text-faint"}>
            {formatCount(company.openPostings)}
          </span>
        )}
      </td>
      <td
        className="num hidden px-3 py-2.5 text-right text-muted md:table-cell"
        title={formatAbsoluteTime(company.lastCheckedAt) ?? undefined}
      >
        {checked ?? <span className="text-faint">—</span>}
      </td>
      <td className="hidden px-5 py-2.5 sm:table-cell">
        <CompanyStatus company={company} />
      </td>
      {action !== undefined ? (
        <td className="px-5 py-2.5">
          <div className="flex justify-end gap-1">{action}</div>
        </td>
      ) : null}
    </tr>
  );
}

import { ExternalLink } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button, Card, CardHeader, ErrorNote, Loading } from "../components/ui";
import { formatCount, formatRelativeTime } from "../format";
import {
  useManualReviewCompanies,
  useMarkSearchLinkOpened,
  useRemoveSearchBoard,
  useSearchLinks,
} from "../hooks";
import { SearchBoardForm } from "./SearchBoardForm";

/** Directory companies shown before "Show all". */
const COMPANY_CAP = 8;
/** Wait this long after the last keystroke before rebuilding the links. */
const KEYWORD_DEBOUNCE_MS = 300;

const byName = (
  a: { name?: string; careersUrl: string },
  b: { name?: string; careersUrl: string },
) =>
  (a.name ?? a.careersUrl).localeCompare(b.name ?? b.careersUrl, undefined, {
    sensitivity: "base",
  });

/**
 * Boards job-hunter can't read (they block automated access or offer no feed), as search links
 * with the user's filters filled in. The user's browser opens them; job-hunter never requests
 * these boards. Also lists directory companies that only post on such boards.
 */
export function BoardsToCheck() {
  const [keyword, setKeyword] = useState<string | undefined>(undefined);
  const [remote, setRemote] = useState<boolean | undefined>(undefined);
  const [query, setQuery] = useState<string | undefined>(undefined);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(keyword), KEYWORD_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [keyword]);
  const links = useSearchLinks({
    ...(query !== undefined ? { keyword: query } : {}),
    ...(remote !== undefined ? { remote } : {}),
  });
  const opened = useMarkSearchLinkOpened();
  const remove = useRemoveSearchBoard();
  /** The board form on screen: a new board, one being edited (its id), or none. */
  const [form, setForm] = useState<"new" | { id: string } | undefined>(undefined);
  const editingId = typeof form === "object" ? form.id : undefined;
  const manualReview = useManualReviewCompanies();
  const [showAll, setShowAll] = useState(false);
  const companies = useMemo(
    () => (manualReview.data ? [...manualReview.data].sort(byName) : []),
    [manualReview.data],
  );
  const shownCompanies = showAll ? companies : companies.slice(0, COMPANY_CAP);
  const view = links.data;

  return (
    <Card>
      <CardHeader
        title="Boards to check"
        action={
          form === "new" ? undefined : (
            <Button variant="secondary" onClick={() => setForm("new")}>
              Add a board
            </Button>
          )
        }
      />
      <p className="mt-1 text-sm text-muted">
        These boards don't let job-hunter read them, so here are searches with your filters filled
        in. They open in your browser. Add any other board you check by hand.
      </p>
      {form === "new" ? <SearchBoardForm onClose={() => setForm(undefined)} /> : null}

      {links.isPending ? <Loading /> : null}
      {links.error ? <ErrorNote error={links.error} /> : null}
      {view ? (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              <span className="text-muted">Search for</span>
              <input
                list="search-link-keywords"
                aria-label="Search keyword"
                className="rounded border border-rule bg-surface px-2 py-1 text-fg"
                value={keyword ?? view.keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="job title"
              />
              <datalist id="search-link-keywords">
                {view.keywords.map((k) => (
                  <option key={k} value={k} />
                ))}
              </datalist>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={remote ?? view.remote}
                onChange={(e) => setRemote(e.target.checked)}
              />
              <span>Remote only</span>
            </label>
          </div>
          {remove.error ? (
            <div className="mt-3">
              <ErrorNote error={remove.error} />
            </div>
          ) : null}
          <ul className="mt-3 divide-y divide-rule">
            {view.links.map((link) => (
              <li key={link.id} className="py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <div className="min-w-0 flex-[1_1_12rem]">
                    <div className="break-words text-fg">{link.name}</div>
                    <div className="text-xs text-muted">
                      {link.applied.length > 0
                        ? `Filters: ${link.applied.join(", ")}`
                        : "No filters (opens the board's search)"}
                      {link.lastOpened
                        ? ` · opened ${formatRelativeTime(link.lastOpened)}`
                        : " · not opened yet"}
                    </div>
                  </div>
                  <div className="flex flex-none items-center gap-1">
                    {link.custom ? (
                      <>
                        <Button
                          variant="ghost"
                          onClick={() => setForm({ id: link.id })}
                          aria-label={`Edit ${link.name}`}
                        >
                          Edit
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() => remove.mutate(link.id)}
                          disabled={remove.isPending}
                          aria-label={`Remove ${link.name}`}
                        >
                          Remove
                        </Button>
                      </>
                    ) : null}
                    <a
                      href={link.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => opened.mutate(link.id)}
                      // A middle-click opens a new tab without a click event.
                      onAuxClick={(e) => {
                        if (e.button === 1) opened.mutate(link.id);
                      }}
                      className="flex items-center gap-1 text-muted hover:text-fg"
                    >
                      search <ExternalLink size={13} aria-hidden="true" />
                    </a>
                  </div>
                </div>
                {link.custom && editingId === link.id ? (
                  <SearchBoardForm
                    id={link.id}
                    initial={link.custom}
                    onClose={() => setForm(undefined)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {companies.length > 0 ? (
        <div className="mt-4">
          <h3 className="text-sm font-medium text-fg">
            Directory companies that post on these boards ({formatCount(companies.length)})
          </h3>
          <ul className="mt-2 divide-y divide-rule">
            {shownCompanies.map((c) => (
              <li
                key={c.careersUrl}
                className="flex h-10 items-center justify-between gap-3 text-sm"
              >
                <span className="min-w-0 truncate text-fg">{c.name ?? c.careersUrl}</span>
                <a
                  href={c.careersUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex flex-none items-center gap-1 text-muted hover:text-fg"
                >
                  open <ExternalLink size={13} aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
          {companies.length > COMPANY_CAP ? (
            <Button variant="ghost" className="mt-2 -ml-2.5" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Show fewer" : `Show all ${formatCount(companies.length)}`}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

/** The command that installs the browser scans use to render careers pages. */
export const BROWSER_INSTALL_COMMAND = "npx playwright install chromium chromium-headless-shell";

/** Playwright's error when its browser binary is missing — typically after Playwright updated. */
const MISSING_BROWSER = /Executable doesn't exist|browserType\.launch:.*(not found|doesn't exist)/i;

/** Box-drawing characters Playwright uses to frame its install banner. */
const BOX_DRAWING = /[─-╿]+/g;

const MAX_SUMMARY = 160;

export type FailureSummary = {
  /** One readable line for a list row. */
  summary: string;
  /** True when the failure is the scan browser not being installed. */
  missingBrowser: boolean;
};

/**
 * A scan failure message as one readable line. Raw messages can be multi-line tool output — a
 * Playwright install banner drawn in box characters, a stack of paths — which overflows a card.
 * The full text stays available to callers (for a tooltip); this is only what a row shows.
 */
export function summarizeFailure(message: string): FailureSummary {
  if (MISSING_BROWSER.test(message)) {
    return { summary: "The scan browser isn't installed.", missingBrowser: true };
  }
  const firstLine =
    message
      .replace(BOX_DRAWING, " ")
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .find((line) => line.length > 0) ?? message.trim();
  const summary =
    firstLine.length > MAX_SUMMARY
      ? `${firstLine.slice(0, MAX_SUMMARY - 1).trimEnd()}…`
      : firstLine;
  return { summary, missingBrowser: false };
}

/** Scan methods that read a board hosted by a job-board vendor, rather than the company's own site.
 *  A 404 there usually means the company closed that board or moved to another vendor. */
const HOSTED_BOARD_METHODS = new Set([
  "ashby",
  "bamboohr",
  "breezy",
  "greenhouse",
  "lever",
  "phenom",
  "recruitee",
  "rippling",
  "smartrecruiters",
  "ukg",
  "workable",
  "workday",
]);

/** An HTTP status in a scan failure: "unexpected status 404", "HTTP 503", "status code 429". */
const HTTP_STATUS = /\b(?:unexpected status|status code|HTTP)\s*:?\s*([1-5]\d{2})\b/i;

/**
 * A failure as a person would explain it: what the HTTP status means for this kind of board, with
 * the status kept in brackets. Falls back to `summarizeFailure` when there is no status to explain.
 *
 * @param method How the company is scanned (a connector source, "browser", "sitemap" or "manual").
 */
export function explainFailure(message: string, method: string): string {
  const { summary, missingBrowser } = summarizeFailure(message);
  if (missingBrowser) return summary;
  const status = Number(HTTP_STATUS.exec(message)?.[1]);
  if (status === 404 || status === 410) {
    return HOSTED_BOARD_METHODS.has(method)
      ? `Job board not found (${status}). The company may have moved to another board.`
      : `Careers page not found (${status}). The page may have moved.`;
  }
  if (status === 401 || status === 403) {
    return `The site refused the request (${status}). It may block automated reads.`;
  }
  if (status === 429) return "The site is rate-limiting requests (429). This usually clears.";
  if (status >= 500 && status < 600) {
    return `The site had a server error (${status}). This usually clears.`;
  }
  return summary;
}

import type { Fetcher } from "@app/net/fetcher";
import { fetchWithRetry } from "./connectors/fetch-feed";

/** Career sites tend to serve their real page to a desktop browser and a stub to unknown clients. */
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Headers for plain-HTTP reads of career-site HTML. */
export const PAGE_HEADERS = { "user-agent": DESKTOP_UA };

export type CareersPage = { html: string; finalUrl: string };

/** What the careers page answered: the page itself on a 2xx, else just the status (none when the
 *  request failed outright) and where it was answered. */
export type CareersPageAnswer = { finalUrl: string; statusCode?: number; page?: CareersPage };

/**
 * One plain GET of a careers page that no host rule recognized, made before the much heavier browser
 * render so discovery can spot what the page is (a Phenom site, a redirect to an ATS board, an
 * embedded board). Never throws.
 */
export async function readCareersPage(
  careersUrl: string,
  fetcher: Fetcher,
): Promise<CareersPageAnswer> {
  const fetched = await fetchWithRetry(
    fetcher,
    careersUrl,
    { headers: PAGE_HEADERS },
    { delaysMs: [] },
  );
  if (!fetched.ok) return { finalUrl: careersUrl };
  const { statusCode, bodyText } = fetched.res;
  const finalUrl = fetched.res.finalUrl || careersUrl;
  if (statusCode < 200 || statusCode >= 300) return { finalUrl, statusCode };
  return { finalUrl, statusCode, page: { html: bodyText, finalUrl } };
}

/** `readCareersPage` for callers that only want the page: null on any failure or non-2xx answer. */
export async function fetchCareersPage(
  careersUrl: string,
  fetcher: Fetcher,
): Promise<CareersPage | null> {
  return (await readCareersPage(careersUrl, fetcher)).page ?? null;
}

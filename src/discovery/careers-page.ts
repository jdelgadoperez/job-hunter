import type { Fetcher } from "@app/net/fetcher";
import { fetchWithRetry } from "./connectors/fetch-feed";

/** Career sites tend to serve their real page to a desktop browser and a stub to unknown clients. */
const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** Headers for plain-HTTP reads of career-site HTML. */
export const PAGE_HEADERS = { "user-agent": DESKTOP_UA };

export type CareersPage = { html: string; finalUrl: string };

/**
 * One plain GET of a careers page that no host rule recognized, made before the much heavier browser
 * render so discovery can spot what the page is (a Phenom site, a redirect to an ATS board, an
 * embedded board). Null on any failure or non-2xx answer, so the caller falls back as before.
 */
export async function fetchCareersPage(
  careersUrl: string,
  fetcher: Fetcher,
): Promise<CareersPage | null> {
  const fetched = await fetchWithRetry(
    fetcher,
    careersUrl,
    { headers: PAGE_HEADERS },
    { delaysMs: [] },
  );
  if (!fetched.ok) return null;
  const { statusCode, bodyText, finalUrl } = fetched.res;
  if (statusCode < 200 || statusCode >= 300) return null;
  return { html: bodyText, finalUrl: finalUrl || careersUrl };
}

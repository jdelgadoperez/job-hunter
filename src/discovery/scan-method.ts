import { resolveAts } from "./resolve-ats";
import { isUnscrapableHost } from "./unscrapable";

/**
 * How a scan reads a company's careers page: the ATS connector's `source` (e.g. `"greenhouse"`) when
 * the URL is a known board, `"manual"` for hosts we deliberately don't scrape (LinkedIn/Indeed/…),
 * and `"browser"` for everything else (the page is rendered and parsed). Mirrors the order
 * `discover()` applies, so the All companies view says what a scan will actually do.
 *
 * A page the URL alone can't place may still be read by a connector: a scan probes it first and
 * hands a Phenom site to the Phenom connector. `postingSource` (the source of the company's open
 * postings, when it has any) carries that over, so a probed site isn't shown as "browser".
 */
export function scanMethod(careersUrl: string, postingSource?: string): string {
  if (isUnscrapableHost(careersUrl)) return "manual";
  const known = resolveAts(careersUrl)?.connector.source;
  if (known) return known;
  return postingSource ?? "browser";
}

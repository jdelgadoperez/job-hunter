import phenomSites from "./connectors/data/phenom-sites.json";
import {
  ashbyConnector,
  bambooHrConnector,
  breezyConnector,
  greenhouseConnector,
  leverConnector,
  phenomConnector,
  recruiteeConnector,
  ripplingConnector,
  smartRecruitersConnector,
  ukgConnector,
  workableConnector,
  workdayConnector,
} from "./connectors/registry";
import type { AtsConnector } from "./connectors/types";

/** Known Phenom site bases (they run on employers' own domains, so no host rule finds them). */
const PHENOM_SITES: readonly string[] = phenomSites.sites;

/** A plain ATS board slug: letters, digits, `_` and `-` only. */
const BOARD_SLUG = /^[A-Za-z0-9_-]+$/;

export type ResolvedAts = { connector: AtsConnector; boardToken: string };

/** Subdomains that are the platform's own site, never a customer board. */
const RESERVED_SUBDOMAINS = new Set(["www", "support", "app", "help"]);

/**
 * For ATS platforms that put the board slug in the subdomain (`{slug}.recruitee.com`,
 * `{slug}.bamboohr.com`, `{slug}.breezy.hr`), extract the slug. Returns null for the apex
 * (no subdomain) and reserved subdomains, which are the platform site rather than a board.
 */
function subdomainBoardToken(host: string, apexSuffix: string): string | null {
  if (!host.endsWith(apexSuffix)) return null;
  const subdomain = host.slice(0, -apexSuffix.length);
  if (!subdomain || RESERVED_SUBDOMAINS.has(subdomain)) return null;
  return subdomain;
}

/**
 * Detect which ATS (if any) backs a careers URL and extract its board token.
 * Returns `null` when no known ATS matches, in which case the caller falls back
 * to the generic browser connector. Parses via `new URL()` host/path rather than
 * regex over the whole string.
 */
export function resolveAts(careersUrl: string): ResolvedAts | null {
  let parsed: URL;
  try {
    parsed = new URL(careersUrl);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();

  const path = `${parsed.origin}${parsed.pathname}`;
  const href = path.endsWith("/") ? path : `${path}/`;
  const phenomBase = PHENOM_SITES.find((base) => href.startsWith(base));
  if (phenomBase) return { connector: phenomConnector, boardToken: phenomBase };

  // Workday and UKG encode the tenant (and more) across the host and path, so each takes the whole
  // careers URL as its "board token" rather than a single path segment.
  if (host.endsWith(".myworkdayjobs.com")) {
    return { connector: workdayConnector, boardToken: careersUrl };
  }
  if (host.endsWith(".ultipro.com")) {
    return { connector: ukgConnector, boardToken: careersUrl };
  }

  // Platforms that put the board slug in the subdomain (apex / reserved subdomains are the platform
  // site, not a board).
  const recruiteeToken = subdomainBoardToken(host, ".recruitee.com");
  if (recruiteeToken) return { connector: recruiteeConnector, boardToken: recruiteeToken };
  if (host.endsWith(".recruitee.com")) return null;

  const bambooHrToken = subdomainBoardToken(host, ".bamboohr.com");
  if (bambooHrToken) return { connector: bambooHrConnector, boardToken: bambooHrToken };
  if (host.endsWith(".bamboohr.com")) return null;

  const breezyToken = subdomainBoardToken(host, ".breezy.hr");
  if (breezyToken) return { connector: breezyConnector, boardToken: breezyToken };
  if (host.endsWith(".breezy.hr")) return null;

  const token = parsed.pathname.split("/").filter(Boolean)[0];
  if (!token) {
    return null;
  }

  if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io") {
    // Embedded boards name the board in a query param: `/embed/job_board?for=<token>`. Unlike a
    // path segment, a query value can carry `/`, `..`, `?` or `#`, which would rewrite the API URL
    // to another board, so only a plain slug is accepted.
    if (token === "embed") {
      const embedded = parsed.searchParams.get("for")?.trim();
      return embedded && BOARD_SLUG.test(embedded)
        ? { connector: greenhouseConnector, boardToken: embedded }
        : null;
    }
    return { connector: greenhouseConnector, boardToken: token };
  }
  if (host === "jobs.lever.co") {
    return { connector: leverConnector, boardToken: token };
  }
  if (host === "jobs.ashbyhq.com") {
    return { connector: ashbyConnector, boardToken: token };
  }
  if (host === "ats.rippling.com") {
    return { connector: ripplingConnector, boardToken: token };
  }
  if (host === "careers.smartrecruiters.com") {
    return { connector: smartRecruitersConnector, boardToken: token };
  }
  if (host === "apply.workable.com") {
    return { connector: workableConnector, boardToken: token };
  }

  return null;
}

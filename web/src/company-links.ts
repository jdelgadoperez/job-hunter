import { companyDisplayName } from "../../src/domain/company-name";
import type { JobPosting } from "./api";

// Shared with the server, which names applications opened from a match the same way.
export { companyDisplayName };

/** A single research link shown on a match card. `key` is stable for React keys and tests. */
export type CompanyLink = {
  key: "website" | "glassdoor" | "linkedin" | "crunchbase";
  label: string;
  href: string;
};

/** The origin (`https://host`) of a URL with a leading `www.` stripped, or null if unparseable. */
function siteOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname.replace(/^www\./, "")}`;
  } catch {
    return null;
  }
}

const ddgSearch = (query: string): string =>
  `https://duckduckgo.com/?q=${encodeURIComponent(query)}`;

/** Sources whose posting URLs are on the company's own site (rendered pages, its sitemap's job
 *  pages). */
const ON_COMPANY_SITE = new Set(["browser", "sitemap"]);

/**
 * Research links for the company behind a posting — website, Glassdoor, LinkedIn, Crunchbase.
 * Tier 1: every link is a deterministic, client-side URL (a scoped search where we can't know the
 * exact page), so this needs no backend and never fetches. For browser- and sitemap-sourced
 * postings the posting URL is on the company's own site, so its origin is a good direct website
 * link; otherwise the website falls back to a search like the rest.
 */
export function companyLinks(
  posting: Pick<JobPosting, "company" | "source" | "url">,
): CompanyLink[] {
  const name = companyDisplayName(posting.company);
  const website = ON_COMPANY_SITE.has(posting.source)
    ? (siteOrigin(posting.url) ?? ddgSearch(name))
    : ddgSearch(name);

  return [
    { key: "website", label: "Website", href: website },
    {
      key: "glassdoor",
      label: "Glassdoor",
      href: `https://www.glassdoor.com/Search/results.htm?keyword=${encodeURIComponent(name)}`,
    },
    {
      key: "linkedin",
      label: "LinkedIn",
      href: `https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(name)}`,
    },
    { key: "crunchbase", label: "Crunchbase", href: ddgSearch(`${name} site:crunchbase.com`) },
  ];
}

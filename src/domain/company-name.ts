// The dashboard imports this file directly (web/src/company-links.ts), so keep it pure: no Node
// APIs and no `@app/*` imports, or the web build breaks.

// Trailing legal/HQ tokens that add noise to a company search rather than identifying it. Kept
// deliberately narrow: `corp`/`co` are excluded because they're frequently part of the real name
// (e.g. "Acme Corp"), whereas `inc`/`llc`/`ltd`/`gmbh`/`hq` are almost always boilerplate.
const NOISE_SUFFIXES = new Set(["inc", "llc", "ltd", "hq", "gmbh"]);

/**
 * A human-readable company name for display and search queries. `posting.company` is often an ATS
 * board token (e.g. `acme-corp`) rather than a clean name, so we de-slug it, drop trailing
 * legal/HQ suffixes, collapse whitespace, and title-case. It never changes a posting's stored
 * `company`, which must stay a slug for ATS liveness re-fetching. Used by the dashboard and when
 * marking a match applied opens an application.
 */
export function companyDisplayName(raw: string): string {
  const words = raw.trim().replace(/[-_]+/g, " ").replace(/\s+/g, " ").split(" ").filter(Boolean);

  while (words.length > 1) {
    const last = words[words.length - 1]?.toLowerCase().replace(/[.,]/g, "") ?? "";
    if (NOISE_SUFFIXES.has(last)) words.pop();
    else break;
  }

  // Only re-case words that are all-lowercase (i.e. slug-derived like "acme"). Words with any
  // existing uppercase are left alone so real display names keep their casing — "IBM", "eBay",
  // "PostgreSQL" must not become "Ibm"/"Ebay"/"Postgresql".
  return words.map((w) => (/[A-Z]/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(" ");
}

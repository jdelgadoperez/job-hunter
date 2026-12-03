/**
 * Role-keyword matching for job titles, shared by the heuristic scorer and the resume suggester so
 * a suggested keyword always matches the titles it came from.
 */

/** Other spellings a title may use for a keyword. Hyphens are handled separately (see below). */
const TITLE_ALIASES: Record<string, string[]> = {
  senior: ["sr", "sr."],
  backend: ["back end"],
  frontend: ["front end"],
  "full stack": ["fullstack"],
  "site reliability": ["sre"],
  "machine learning": ["ml"],
  mobile: ["ios", "android"],
  "tech lead": ["technical lead"],
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const patternCache = new Map<string, RegExp>();

/** Whole-word match for a keyword or any of its aliases ("staff" doesn't match "Staffing"). */
function keywordPattern(keyword: string): RegExp {
  let pattern = patternCache.get(keyword);
  if (!pattern) {
    const forms = [keyword, ...(TITLE_ALIASES[keyword] ?? [])].map(escapeRegExp);
    pattern = new RegExp(`(?<![a-z0-9])(?:${forms.join("|")})(?![a-z0-9])`);
    patternCache.set(keyword, pattern);
  }
  return pattern;
}

/**
 * Whether a lower-cased title contains the keyword as a whole word, ignoring hyphens:
 * "full stack" matches "Full-Stack", and "backend" matches "Back-end".
 */
export function titleHasKeyword(title: string, keyword: string): boolean {
  const lower = title.toLowerCase();
  const pattern = keywordPattern(keyword);
  return [lower, lower.replace(/-/g, " "), lower.replace(/-/g, "")].some((h) => pattern.test(h));
}

/**
 * Role-keyword matching for job titles, shared by the heuristic scorer and the resume suggester so
 * a suggested keyword always matches the titles it came from.
 */

/** Other spellings a title may use for a keyword. Hyphens are treated as spaces (see below). */
const TITLE_ALIASES: Record<string, string[]> = {
  senior: ["sr", "sr."],
  backend: ["back end"],
  frontend: ["front end"],
  "full stack": ["fullstack"],
  "site reliability": ["sre"],
  "machine learning": ["ml"],
  mobile: ["ios", "android"],
  "tech lead": ["technical lead"],
  "product manager": ["product management", "product lead", "pm"],
  "user experience": ["ux"],
  recruiter: ["recruiting"],
  vp: ["vice president"],
};

/**
 * Seniority words. They say how senior a role is, not what it is, so on their own they earn no
 * title credit ("Senior Account Executive" shouldn't look like a match); they count only alongside
 * a focus keyword.
 */
export const SENIORITY_KEYWORDS = new Set([
  "senior",
  "staff",
  "principal",
  "lead",
  "junior",
  "distinguished",
  "associate",
  "group",
  "director",
  "head of",
  "vp",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const patternCache = new Map<string, RegExp>();

/** Whole-word match for a keyword or any of its aliases ("staff" doesn't match "Staffing"). */
function keywordPattern(keyword: string): RegExp {
  let pattern = patternCache.get(keyword);
  if (!pattern) {
    const forms = [keyword, ...(TITLE_ALIASES[keyword] ?? [])].map((f) =>
      escapeRegExp(f.replace(/-/g, " ")),
    );
    pattern = new RegExp(`(?<![a-z0-9])(?:${forms.join("|")})(?![a-z0-9])`, "g");
    patternCache.set(keyword, pattern);
  }
  return pattern;
}

/** Lower-case with hyphens as spaces: same length as the input, so match offsets line up. */
function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/-/g, " ");
}

/** Character spans where the keyword (or an alias) appears in the normalized title. */
function keywordSpans(normalized: string, keyword: string): [number, number][] {
  const pattern = keywordPattern(keyword);
  pattern.lastIndex = 0;
  return [...normalized.matchAll(pattern)].map((m) => [m.index, m.index + m[0].length]);
}

/**
 * Whether a title contains the keyword as a whole word, ignoring hyphens: "full stack" matches
 * "Full-Stack", "backend" matches "Back-end".
 */
export function titleHasKeyword(title: string, keyword: string): boolean {
  return keywordSpans(normalizeTitle(title), keyword).length > 0;
}

/**
 * How many distinct role-keyword hits a title has. Keywords whose matches overlap count once
 * ("platform", "platform engineer" and "product platform" all hit "Product Platform Engineer" as one
 * idea), and seniority words count only when a focus keyword also hits.
 */
export function titleKeywordHits(title: string, keywords: string[]): number {
  const normalized = normalizeTitle(title);
  const spans: { span: [number, number]; seniority: boolean }[] = [];
  for (const keyword of keywords) {
    const seniority = SENIORITY_KEYWORDS.has(keyword);
    for (const span of keywordSpans(normalized, keyword)) spans.push({ span, seniority });
  }
  if (!spans.some((s) => !s.seniority)) return 0;

  // Merge overlapping spans; each merged group is one hit.
  spans.sort((a, b) => a.span[0] - b.span[0]);
  let groups = 0;
  let end = -1;
  for (const { span } of spans) {
    if (span[0] >= end) groups += 1;
    end = Math.max(end, span[1]);
  }
  return groups;
}

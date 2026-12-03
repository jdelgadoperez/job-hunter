/**
 * Offline role-keyword suggestions from resume text. Looks at lines that read like job titles
 * (short, with a role noun such as "engineer" or "developer") and picks out the seniority and focus
 * words in them, most frequent first. Suggestions only: the user chooses which to keep.
 */

/** Title vocabulary: each pattern maps to the keyword we suggest (as the scorer matches titles). */
const TITLE_TERMS: { pattern: RegExp; keyword: string }[] = [
  { pattern: /\b(senior|sr\.?)(?=\s|$|[^a-z])/, keyword: "senior" },
  { pattern: /\bstaff\b/, keyword: "staff" },
  { pattern: /\bprincipal\b/, keyword: "principal" },
  { pattern: /\btech(nical)? lead\b/, keyword: "tech lead" },
  { pattern: /\bback[\s-]?end\b/, keyword: "backend" },
  { pattern: /\bfront[\s-]?end\b/, keyword: "frontend" },
  { pattern: /\bfull[\s-]?stack\b/, keyword: "full stack" },
  { pattern: /\bplatform\b/, keyword: "platform" },
  { pattern: /\binfrastructure\b/, keyword: "infrastructure" },
  { pattern: /\bsite reliability\b|\bsre\b/, keyword: "site reliability" },
  { pattern: /\bdevops\b/, keyword: "devops" },
  { pattern: /\bcloud\b/, keyword: "cloud" },
  { pattern: /\bdata\b/, keyword: "data" },
  { pattern: /\bmachine learning\b|\bml\b/, keyword: "machine learning" },
  { pattern: /\bmobile\b|\bios\b|\bandroid\b/, keyword: "mobile" },
  { pattern: /\bsecurity\b/, keyword: "security" },
  { pattern: /\bsoftware engineer\b/, keyword: "software engineer" },
  { pattern: /\bsoftware developer\b/, keyword: "software developer" },
  { pattern: /\barchitect\b/, keyword: "architect" },
  { pattern: /\bengineering manager\b/, keyword: "engineering manager" },
];

/** A line counts as a title when it names a role and is short enough not to be a sentence. */
const ROLE_NOUN = /\b(engineer|engineering|developer|architect|sre|lead|manager)\b/;
const MAX_TITLE_WORDS = 14;
const BULLET = /^\s*(?:[-•·▪◦‣–]|\*\s|\+\s|\d+[.)]\s)/;

/** Up to this many suggestions, most frequent first. */
export const MAX_ROLE_KEYWORD_SUGGESTIONS = 8;

export function suggestRoleKeywords(resumeText: string): string[] {
  const counts = new Map<string, number>();
  for (const raw of resumeText.split(/\r?\n/)) {
    // Bullet points describe work, not titles ("- Led the data platform migration for engineering").
    if (BULLET.test(raw)) continue;
    // Strip markdown markers so "### Senior Engineer" reads like any other title line.
    const line = raw
      .toLowerCase()
      .replace(/[#*_`>]/g, " ")
      .trim();
    if (!line || !ROLE_NOUN.test(line)) continue;
    if (line.split(/\s+/).length > MAX_TITLE_WORDS) continue;
    for (const { pattern, keyword } of TITLE_TERMS) {
      if (pattern.test(line)) counts.set(keyword, (counts.get(keyword) ?? 0) + 1);
    }
  }
  // Map keeps first-seen order, and sort is stable, so ties stay in resume order (newest role first).
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ROLE_KEYWORD_SUGGESTIONS)
    .map(([keyword]) => keyword);
}

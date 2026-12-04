/**
 * Offline role-keyword suggestions from resume text. Looks at lines that read like job titles
 * (short, with a role noun such as "engineer", "manager" or "designer") and picks out the seniority
 * and focus words in them, most frequent first. Suggestions only: the user chooses which to keep.
 *
 * The vocabulary spans job families (engineering, product, design, data, marketing, sales, people,
 * customer, operations), not just engineering: every user shares it.
 */

/** Title vocabulary: each pattern maps to the keyword we suggest (as the scorer matches titles). */
const TITLE_TERMS: { pattern: RegExp; keyword: string }[] = [
  { pattern: /\b(senior|sr\.?)(?=\s|$|[^a-z])/, keyword: "senior" },
  { pattern: /\bstaff\b/, keyword: "staff" },
  { pattern: /\bprincipal\b/, keyword: "principal" },
  { pattern: /\bassociate\b/, keyword: "associate" },
  { pattern: /\bgroup\b(?=.*\b(manager|director|lead)\b)/, keyword: "group" },
  { pattern: /\bdirector\b/, keyword: "director" },
  { pattern: /\bhead of\b/, keyword: "head of" },
  { pattern: /\bvp\b|\bvice president\b/, keyword: "vp" },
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
  // Product
  { pattern: /\bproduct manage(r|ment)\b|\bproduct lead\b/, keyword: "product manager" },
  { pattern: /\bproduct owner\b/, keyword: "product owner" },
  { pattern: /\bgrowth\b/, keyword: "growth" },
  { pattern: /\bprogram manager\b/, keyword: "program manager" },
  { pattern: /\bproject manager\b/, keyword: "project manager" },
  // Design and research
  { pattern: /\bdesigner\b/, keyword: "designer" },
  { pattern: /\bux\b|\buser experience\b/, keyword: "user experience" },
  { pattern: /\bresearcher\b/, keyword: "researcher" },
  // Data
  { pattern: /\banalyst\b/, keyword: "analyst" },
  { pattern: /\bscientist\b/, keyword: "scientist" },
  { pattern: /\banalytics\b/, keyword: "analytics" },
  // Go-to-market, customer, people, operations
  { pattern: /\bmarketing\b/, keyword: "marketing" },
  { pattern: /\baccount executive\b/, keyword: "account executive" },
  { pattern: /\bsales\b/, keyword: "sales" },
  { pattern: /\bcustomer success\b/, keyword: "customer success" },
  { pattern: /\brecruit(er|ing)\b/, keyword: "recruiter" },
  { pattern: /\btalent acquisition\b/, keyword: "talent acquisition" },
  { pattern: /\boperations\b/, keyword: "operations" },
];

/** A line counts as a title when it names a role and is short enough not to be a sentence. */
const ROLE_NOUN =
  /\b(engineer|engineering|developer|architect|sre|lead|manager|owner|director|head of|vp|designer|researcher|analyst|scientist|account executive|recruiter)\b/;
/**
 * Nouns that also turn up in summary sentences ("senior consultant driving growth through sales").
 * They mark a title only where the title ends: at the end of the line or before a separator.
 */
const GENERIC_ROLE_NOUN =
  /\b(specialist|strategist|consultant|marketer|representative|executive|head)(?=\s*(?:$|[,|·(@—–]|\s-\s|\sat\s))/;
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
    if (!line || !(ROLE_NOUN.test(line) || GENERIC_ROLE_NOUN.test(line))) continue;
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

/**
 * Professional licenses: the credentials a user holds and where, and the license requirements a
 * posting states. Field-neutral: nothing here knows which profession a license belongs to.
 *
 * Posting extraction is deliberately conservative. It only reads explicit phrasing ("licensed in
 * California", "an active Oregon license", "license in any state", "multistate/compact license")
 * and never guesses a jurisdiction. A posting it can't read gets no requirement, so it's never
 * flagged.
 */

import credentialData from "./data/credentials.json";
import {
  COMPACT_JURISDICTION,
  JURISDICTION_NAMES_LONGEST_FIRST,
  normalizeJurisdiction,
  US_STATE_CODES,
} from "./jurisdictions";

/** A credential the user holds and the jurisdictions it's valid in (canonical names). */
export type Credential = { name: string; jurisdictions: string[] };

/** What a posting says about licensure. */
export type LicenseRequirement = {
  /** Specific jurisdictions named (canonical names), in order of appearance. */
  jurisdictions: string[];
  /** "Licensed in any state" or similar. */
  anyJurisdiction: boolean;
  /** A multistate/compact license is accepted. */
  compact: boolean;
};

/**
 * `met`: a credential covers the requirement. `unmet`: the user listed credentials and none
 * covers it. `unknown`: the user listed no credentials, so nothing is flagged.
 */
export type LicenseStatus = "met" | "unmet" | "unknown";

const LICENSE_WORD = "(?:licen[sc](?:e|ed|es|ure|ing)|credentialed)";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const NAME_ALTERNATION = JURISDICTION_NAMES_LONGEST_FIRST.map(escapeRegExp).join("|");

/** "licensed in (the state of) <clause>": the clause is scanned for one or more jurisdictions. */
const LICENSED_IN = new RegExp(
  // Up to four words may sit between the license word and "in" ("licensed veterinary technician in").
  String.raw`\b${LICENSE_WORD}\b(?:\s+[\w/-]+){0,4}?\s+(?:in|by|from|within)\s+(?:the\s+)?(?:states?\s+(?:of\s+)?|provinces?\s+(?:of\s+)?)?([^.;:\n()]{1,120})`,
  "gi",
);

/** "<Name> licensed", "<Name>-licensed", "an active <Name> license". */
const NAME_LICENSED = new RegExp(
  String.raw`\b(${NAME_ALTERNATION})(?:\s+state)?[\s-]+(?:${LICENSE_WORD}|registered)\b`,
  "gi",
);

const ANY_JURISDICTION = new RegExp(
  String.raw`\b${LICENSE_WORD}\b[^.;\n]{0,40}?\bany\s+(?:u\.?s\.?\s+)?(?:state|jurisdiction|province)\b|\bany\s+(?:u\.?s\.?\s+)?state\s+${LICENSE_WORD}\b`,
  "i",
);

const COMPACT = new RegExp(
  String.raw`\b(?:multi-?state|compact)\s+${LICENSE_WORD}\b|\blicensure\s+compact\b|\bNLC\b`,
  "i",
);

/** One compiled whole-word pattern per jurisdiction name, longest first. */
const NAME_PATTERNS = JURISDICTION_NAMES_LONGEST_FIRST.map((key) => ({
  name: normalizeJurisdiction(key) ?? key,
  pattern: new RegExp(String.raw`(?<![\w])${escapeRegExp(key)}(?![\w])`, "gi"),
}));

/** Jurisdictions spelled out in full in a clause, in order of appearance. */
function namedJurisdictions(clause: string): string[] {
  const found: { index: number; name: string }[] = [];
  let rest = clause;
  for (const { name, pattern } of NAME_PATTERNS) {
    for (const match of rest.matchAll(pattern)) found.push({ index: match.index, name });
    // Blank out matches so "Virginia" doesn't also match inside "West Virginia".
    rest = blankOut(rest, pattern);
  }
  return found.sort((a, b) => a.index - b.index).map((f) => f.name);
}

/**
 * US state codes, but only as a list right at the start of a clause ("licensed in CA", "licensed
 * in TX, OK or NM"). Anywhere else, capitalized two-letter words are too often not states ("OR",
 * "IN", "PA" the credential, "MA" in an address).
 */
function leadingStateCodes(clause: string): string[] {
  const list = /^\s*([A-Z]{2}(?:\s*(?:,|\/|\bor\b|\band\b)\s*[A-Z]{2})*)(?![\w])/.exec(clause);
  if (!list?.[1]) return [];
  return [...list[1].matchAll(/[A-Z]{2}/g)]
    .map((m) => m[0])
    .filter((code) => US_STATE_CODES.has(code))
    .map((code) => normalizeJurisdiction(code) ?? code);
}

/**
 * A sentence about the employer's own licensing ("We are licensed in all 50 states", "Acme is
 * licensed by the New York DFS"), not a requirement of the candidate.
 */
const EMPLOYER_LICENSE =
  /\b(?:we\s+are|we're|we\s+have\s+been|our\s+\w+\s+(?:is|are))\s+(?:fully\s+)?licen[sc]ed\b|\bwe\s+hold\b[^.]{0,40}\blicen[sc]e|\b(?:is|are)\s+(?:fully\s+)?licen[sc]ed\s+by\b/i;

/** A driver's or commercial driving license, not a professional one. */
const DRIVING_LICENSE = /\bdriv(?:er'?s|ers|ing)\s+licen[sc]e|\bCDL\b|\bcommercial\s+driv/i;

/**
 * Licensing as a business, product or legal activity ("software licensing", "SaaS license",
 * "licensing agreements", "license keys"), not a credential. Only the noun forms (license,
 * licenses, licensing) are read: "licensed" and "licensure" describe a person, so "vet tech
 * licensed in Ohio" stays a requirement.
 *
 * The word lists are split by which noun form they may touch, because "<word> license" and
 * "license <word>" are often a credential ("radiologic technology license", "compact license
 * contract", "license fees in Ohio") while "<word> licensing" and "licensing <word>" almost never
 * are. "License management" is skipped unless a jurisdiction or qualifier ("active", "valid",
 * "state") sits right before it. The tests pin the collisions each list avoids.
 */
/** Space or any dash between words ("open-source", "open–source", "open source"). */
const SPACE_OR_DASH = String.raw`[\s\u2010-\u2015-]+`;
/** Before any license noun: "software licensing", "SaaS license", "open-source licenses". */
const COMMERCIAL_MODIFIERS = [
  "software",
  "saas",
  `open(?:${SPACE_OR_DASH})?source`,
  "oss",
  "ip",
  "trademark",
  "cloud",
  "enterprise",
  "subscription",
  `end(?:${SPACE_OR_DASH})?user`,
].join("|");
/**
 * Before "licensing" only. As a gerund these are business activities ("product licensing",
 * "technology licensing"), while "<word> license" can be a credential ("radiologic technology
 * license", "vendor license", "patent license").
 */
const LICENSING_ACTIVITY_MODIFIERS = [
  "product",
  "content",
  "technology",
  "patent",
  "music",
  "media",
  "brand",
  "data",
  "vendor",
  "commercial",
].join("|");
/** After "licensing" only: "licensing revenue", "licensing fees" ("license fees" can be a perk). */
const LICENSING_BUSINESS_NOUNS = [
  "revenues?",
  "agreements?",
  "deals?",
  "models?",
  "strategy",
  "terms",
  "negotiations?",
  "portfolios?",
  "partnerships?",
  "royalt(?:y|ies)",
  "fees?",
  "contracts?",
].join("|");
/** After "license(s)": nouns that only fit software ("license keys"). */
const SOFTWARE_LICENSE_NOUNS = ["keys?", "servers?", "spend", "tracking", "optimization"].join("|");
/** Words that, right before "license", mark it as a person's own license. */
const PERSONAL_LICENSE_QUALIFIERS = [
  "active",
  "valid",
  "current",
  "unrestricted",
  "professional",
  "state",
  "your",
  "their",
  "compact",
  "multi-?state",
].join("|");
const LICENSE_NOUN = "licen[sc](?:es?|ing)";
const LICENSE_SINGULAR_PLURAL = "licen[sc]es?";
const LICENSING = "licen[sc]ing";
const COMMERCIAL_LICENSE = new RegExp(
  [
    String.raw`\b(?:${COMMERCIAL_MODIFIERS})${SPACE_OR_DASH}${LICENSE_NOUN}\b`,
    String.raw`\b(?:${LICENSING_ACTIVITY_MODIFIERS})${SPACE_OR_DASH}${LICENSING}\b`,
    // "licensing revenue", "licensing and royalty agreements"
    String.raw`\b${LICENSING}(?:\s+(?:and|or|&)\s+[\w-]+)?\s+(?:${LICENSING_BUSINESS_NOUNS})\b`,
    String.raw`\b${LICENSE_SINGULAR_PLURAL}\s+(?:${SOFTWARE_LICENSE_NOUNS})\b`,
    // "license management", unless a jurisdiction or qualifier marks it as the candidate's own
    // license ("Active Ohio license management experience")
    String.raw`(?<!\b(?:${NAME_ALTERNATION}|${PERSONAL_LICENSE_QUALIFIERS})${SPACE_OR_DASH})\b${LICENSE_SINGULAR_PLURAL}\s+management\b`,
  ].join("|"),
  "gi",
);

/** Replace each match with spaces, keeping offsets and word boundaries intact. */
function blankOut(text: string, pattern: RegExp): string {
  return text.replace(pattern, (m) => " ".repeat(m.length));
}

/** Cheap pre-check: most postings never mention licensing, so skip the full scan for them. */
const MENTIONS_LICENSING = /licen[sc]|credentialed|\bNLC\b|\bregistered\b/i;

/**
 * Split into sentences/lines, dropping ones about the employer's own licensing or about driving,
 * and blanking out commercial licensing phrases so a real requirement in the same sentence still
 * reads ("Experience with software licensing; must be licensed in Ohio").
 */
function candidateText(text: string): string {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => !EMPLOYER_LICENSE.test(sentence) && !DRIVING_LICENSE.test(sentence))
    .map((sentence) => blankOut(sentence, COMMERCIAL_LICENSE))
    .join("\n");
}

/** The license requirement a posting states, or undefined when it doesn't state one we can read. */
export function extractLicenseRequirement(fullText: string): LicenseRequirement | undefined {
  if (!MENTIONS_LICENSING.test(fullText)) return undefined;
  const text = candidateText(fullText);
  const jurisdictions: string[] = [];
  for (const match of text.matchAll(LICENSED_IN)) {
    const clause = match[1] ?? "";
    jurisdictions.push(...leadingStateCodes(clause), ...namedJurisdictions(clause));
  }
  for (const match of text.matchAll(NAME_LICENSED)) {
    const name = normalizeJurisdiction(match[1] ?? "");
    if (name) jurisdictions.push(name);
  }
  const anyJurisdiction = ANY_JURISDICTION.test(text);
  const compact = COMPACT.test(text);
  const unique = [...new Set(jurisdictions)].filter((j) => j !== COMPACT_JURISDICTION);
  if (unique.length === 0 && !anyJurisdiction && !compact) return undefined;
  return { jurisdictions: unique, anyJurisdiction, compact };
}

/** Whether the user's credentials cover a requirement (see `LicenseStatus`). */
export function licenseStatus(
  requirement: LicenseRequirement,
  credentials: Credential[],
): LicenseStatus {
  if (credentials.length === 0) return "unknown";
  const held = new Set(credentials.flatMap((c) => c.jurisdictions));
  if (held.size === 0) return "unknown";
  if (requirement.anyJurisdiction) return "met";
  if (requirement.compact && held.has(COMPACT_JURISDICTION)) return "met";
  if (requirement.jurisdictions.some((j) => held.has(j))) return "met";
  // "Compact license accepted" alone, with no state named, isn't something we can rule out.
  if (requirement.jurisdictions.length === 0) return "unknown";
  return "unmet";
}

/** A short human description, e.g. "a license in California or Oregon". */
export function describeRequirement(requirement: LicenseRequirement): string {
  if (requirement.anyJurisdiction) return "a license in any state";
  const parts = [...requirement.jurisdictions];
  if (requirement.compact) parts.push("a multistate compact");
  if (parts.length === 0) return "a license";
  const list =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} or ${parts.at(-1)}`;
  return `a license in ${list}`;
}

type CredentialEntry = { name: string; aliases: string[] };
const CREDENTIALS = (credentialData as { credentials: CredentialEntry[] }).credentials;

/** Short all-caps names (RN, PE, PA-C) match case-sensitively; everything else ignores case. */
function credentialPattern(term: string): RegExp {
  const caseSensitive = /^[A-Z][A-Za-z-]{0,5}$/.test(term) && term === term.toUpperCase();
  return new RegExp(String.raw`(?<![\w-])${escapeRegExp(term)}(?![\w-])`, caseSensitive ? "" : "i");
}

const CREDENTIAL_PATTERNS = CREDENTIALS.map((entry) => ({
  name: entry.name,
  patterns: [entry.name, ...entry.aliases].map(credentialPattern),
}));

/**
 * Credentials a resume mentions, each with the jurisdictions spelled out on the same line. A
 * suggestion only: the user confirms (and can edit) before anything is saved.
 */
export function suggestCredentials(resumeText: string): Credential[] {
  const byName = new Map<string, Set<string>>();
  for (const line of resumeText.split("\n")) {
    for (const { name, patterns } of CREDENTIAL_PATTERNS) {
      if (!patterns.some((p) => p.test(line))) continue;
      const held = byName.get(name) ?? new Set<string>();
      // Only spelled-out names: on a resume line, a two-letter word is as likely an address
      // ("Boston, MA") or part of the credential ("PA-C") as a license state.
      for (const j of namedJurisdictions(line)) held.add(j);
      if (/\b(?:multi-?state|compact)\b/i.test(line)) held.add(COMPACT_JURISDICTION);
      byName.set(name, held);
    }
  }
  return [...byName].map(([name, held]) => ({ name, jurisdictions: [...held] }));
}

/** Validate and normalize user-entered credentials; throws with a readable message on bad input. */
export function normalizeCredentials(input: unknown): Credential[] {
  if (!Array.isArray(input)) throw new Error("expected credentials to be an array");
  const out = new Map<string, Set<string>>();
  for (const item of input) {
    const record = item as { name?: unknown; jurisdictions?: unknown };
    if (typeof record?.name !== "string" || !record.name.trim()) {
      throw new Error("each credential needs a name");
    }
    if (!Array.isArray(record.jurisdictions)) {
      throw new Error(`"${record.name}" needs a jurisdictions array`);
    }
    const name = record.name.trim().replace(/\s+/g, " ");
    const held = out.get(name) ?? new Set<string>();
    for (const raw of record.jurisdictions) {
      const jurisdiction = typeof raw === "string" ? normalizeJurisdiction(raw) : undefined;
      if (!jurisdiction) throw new Error(`unknown jurisdiction: ${String(raw)}`);
      held.add(jurisdiction);
    }
    out.set(name, held);
  }
  return [...out].map(([name, held]) => ({ name, jurisdictions: [...held] }));
}

/** "CVT (Ohio); RN (Ohio, Multistate compact)" for the Claude prompts. */
export function formatCredentials(credentials: Credential[]): string {
  return credentials
    .map((c) => (c.jurisdictions.length > 0 ? `${c.name} (${c.jurisdictions.join(", ")})` : c.name))
    .join("; ");
}

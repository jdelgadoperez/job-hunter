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

const LICENSE_WORD = "(?:licen[sc](?:e|ed|es|ure|sing)|credentialed)";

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

/** Jurisdictions named in a clause: full names (any case) and uppercase US codes. */
function jurisdictionsIn(clause: string): string[] {
  const found: { index: number; name: string }[] = [];
  let rest = clause;
  for (const key of JURISDICTION_NAMES_LONGEST_FIRST) {
    const pattern = new RegExp(String.raw`(?<![\w])${escapeRegExp(key)}(?![\w])`, "gi");
    for (const match of rest.matchAll(pattern)) {
      const name = normalizeJurisdiction(key);
      if (name) found.push({ index: match.index, name });
    }
    // Blank out matches so "Virginia" doesn't also match inside "West Virginia".
    rest = rest.replace(pattern, (m) => " ".repeat(m.length));
  }
  for (const match of rest.matchAll(/(?<![\w])([A-Z]{2})(?![\w])/g)) {
    const code = match[1] ?? "";
    if (US_STATE_CODES.has(code)) {
      const name = normalizeJurisdiction(code);
      if (name) found.push({ index: match.index, name });
    }
  }
  return found.sort((a, b) => a.index - b.index).map((f) => f.name);
}

/**
 * A sentence about the employer's own licensing ("We are licensed in all 50 states", "Acme is
 * licensed by the New York DFS"), not a requirement of the candidate.
 */
const EMPLOYER_LICENSE =
  /\b(?:we\s+are|we're|we\s+hold|our\s+\w+\s+(?:is|are))\b|\b(?:is|are)\s+(?:fully\s+)?licen[sc]ed\s+by\b/i;

/** Split into sentences/lines, dropping ones about the employer's own licensing. */
function candidateText(text: string): string {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => !EMPLOYER_LICENSE.test(sentence))
    .join("\n");
}

/** The license requirement a posting states, or undefined when it doesn't state one we can read. */
export function extractLicenseRequirement(fullText: string): LicenseRequirement | undefined {
  const text = candidateText(fullText);
  const jurisdictions: string[] = [];
  for (const match of text.matchAll(LICENSED_IN)) {
    jurisdictions.push(...jurisdictionsIn(match[1] ?? ""));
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
 * Credentials a resume mentions, each with the jurisdictions named on the same line. A suggestion
 * only: the user confirms before anything is saved.
 */
export function suggestCredentials(resumeText: string): Credential[] {
  const byName = new Map<string, Set<string>>();
  for (const line of resumeText.split("\n")) {
    for (const { name, patterns } of CREDENTIAL_PATTERNS) {
      if (!patterns.some((p) => p.test(line))) continue;
      const held = byName.get(name) ?? new Set<string>();
      for (const j of jurisdictionsIn(line)) held.add(j);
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

/** "CVT (Florida); RN (Florida, Multistate compact)" for the Claude prompts. */
export function formatCredentials(credentials: Credential[]): string {
  return credentials
    .map((c) => (c.jurisdictions.length > 0 ? `${c.name} (${c.jurisdictions.join(", ")})` : c.name))
    .join("; ");
}

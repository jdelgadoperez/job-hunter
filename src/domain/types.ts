export type ResumeParser = "keywords" | "ai" | "ai-fallback";

/** A resume skill the dictionary doesn't recognize; `category` is Claude's guess when it parsed. */
export type UnknownSkill = { name: string; category?: string };

export type SkillProfile = {
  skills: string[];
  roleKeywords: string[];
  /** Title words suggested from the last uploaded resume (the user picks which become roleKeywords). */
  suggestedRoleKeywords?: string[];
  /** Skills found on the last uploaded resume that the dictionary doesn't know (add-to-dictionary candidates). */
  unknownSkills?: UnknownSkill[];
  /** How the last resume was parsed: the keyword parser, Claude, or Claude failing back to keywords. */
  parsedWith?: ResumeParser;
  categories: string[];
  yearsExperience?: number;
  /** Professional licenses the user holds and where (see `src/domain/licenses.ts`). */
  credentials?: { name: string; jurisdictions: string[] }[];
  /** Credentials found on the last uploaded resume, for the user to confirm. */
  suggestedCredentials?: { name: string; jurisdictions: string[] }[];
  /**
   * Opt-in field packs the last uploaded resume has enough skills for, with the skills it found
   * (they're off, so the parser didn't add them). Turning a pack on adds these skills.
   */
  fieldPackSuggestions?: { pack: string; skills: string[] }[];
  /**
   * Fields the user excluded (field-pack labels). Never stored: set only on the copy of the
   * profile the Claude prompts receive (see `profileForPrompts`).
   */
  excludedFields?: string[];
};

export type JobPosting = {
  id: string;
  // For ATS-sourced postings this is the board token (the careers-URL slug), which
  // `fetchLivenessSignal` re-uses to re-fetch the feed; the browser fallback stores the
  // human-readable company name. Keep this contract in mind before "fixing" it to always
  // be a display name — doing so would break ATS liveness re-fetching.
  company: string;
  title: string;
  url: string;
  source: string;
  description: string;
  /** The scan got no text for this job (the request failed, or its answer had none), so
   * `description` only stands in for it (title and location). Never stored: the scan swaps in the
   * stored description, when there is one. */
  descriptionUnread?: true;
  location?: string;
  remote?: boolean;
  country?: string;
  postedAt?: Date;
  fetchedAt: Date;
  /** Stable id of the company this posting belongs to (hash of the company's normalized careers
   * URL). Optional: legacy DB rows and feed rows from an old worker lack it. */
  companyId?: string;
};

export type MatchResult = {
  score: number;
  matchedSkills: string[];
  missingSkills: string[];
  rationale?: string;
};

export type LiveStatus = "live" | "expired" | "unknown";

export type Warning = {
  source: string;
  message: string;
  /** The careers URL this warning is about, when it's a per-company fetch failure. Absent for
   * source-level failures (e.g. a lead source erroring) and the unscrapable-host skip notice —
   * those aren't retry targets. */
  careersUrl?: string;
};

export interface Scorer {
  score(profile: SkillProfile, posting: JobPosting): MatchResult | Promise<MatchResult>;
}

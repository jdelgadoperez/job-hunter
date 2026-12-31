// Typed client for the job-hunter local server. Response shapes are defined as zod schemas and
// validated at the boundary in `request()`, so a server-side shape change surfaces as a thrown
// error on the first request rather than silently propagating `undefined` through the UI. Types
// are derived from the schemas via `z.infer`; they mirror `src/server` and the domain types and are
// kept in sync by hand (the server is a separate build target, so there's no shared import).

import { z } from "zod";

const JobPostingSchema = z.object({
  id: z.string(),
  company: z.string(),
  title: z.string(),
  url: z.string(),
  source: z.string(),
  description: z.string(),
  location: z.string().optional(),
  remote: z.boolean().optional(),
  country: z.string().optional(),
  postedAt: z.string().optional(),
  fetchedAt: z.string(),
});
export type JobPosting = z.infer<typeof JobPostingSchema>;

const MatchResultSchema = z.object({
  score: z.number(),
  matchedSkills: z.array(z.string()),
  missingSkills: z.array(z.string()),
  rationale: z.string().optional(),
});
export type MatchResult = z.infer<typeof MatchResultSchema>;

const UserActionSchema = z.enum(["saved", "dismissed", "applied"]);
export type UserAction = z.infer<typeof UserActionSchema>;

// Mirrors `LicenseCheck` in src/matching/license-check.ts.
const LicenseCheckSchema = z.object({
  requirement: z.object({
    jurisdictions: z.array(z.string()),
    anyJurisdiction: z.boolean(),
    compact: z.boolean(),
  }),
  status: z.enum(["met", "unmet", "unknown"]),
  description: z.string(),
});
export type LicenseCheck = z.infer<typeof LicenseCheckSchema>;

const ScoredPostingSchema = z.object({
  // The list leaves descriptions out: cards don't show them, and they're most of the payload.
  posting: JobPostingSchema.omit({ description: true }),
  result: MatchResultSchema,
  action: UserActionSchema.nullable(),
  expired: z.boolean(),
  /** The license the posting asks for, when it states one. */
  license: LicenseCheckSchema.optional(),
});
export type ScoredPosting = z.infer<typeof ScoredPostingSchema>;

// Mirrors `MatchPage` in src/server/match-page.ts.
const MatchPageSchema = z.object({
  items: z.array(ScoredPostingSchema),
  total: z.number(),
  countries: z.array(z.string()),
  unknownLocation: z.number(),
});
export type MatchPage = z.infer<typeof MatchPageSchema>;

/** Mirrors `MATCH_SORTS` in src/storage/repository.ts. */
export type MatchSort = "score" | "posted" | "company";

export type MatchFilters = {
  includeExpired?: boolean;
  includeDismissed?: boolean;
  remoteOnly?: boolean;
  country?: string;
  includeApplied?: boolean;
  onlyApplied?: boolean;
  search?: string;
  /** Hide postings that need a license the user doesn't hold. */
  hideUnlicensed?: boolean;
};

const TrackedCompanySchema = z.object({ careersUrl: z.string(), name: z.string().optional() });

const JobBoardFeedSchema = z.object({ url: z.string(), name: z.string().optional() });
export type JobBoardFeed = z.infer<typeof JobBoardFeedSchema>;
export type TrackedCompany = z.infer<typeof TrackedCompanySchema>;

const SkillSchema = z.object({ name: z.string(), category: z.string() });
export type Skill = z.infer<typeof SkillSchema>;

const SkillAliasSchema = z.object({ alias: z.string(), skill: z.string() });
export type SkillAlias = z.infer<typeof SkillAliasSchema>;

const CompanyRefSchema = z.object({ careersUrl: z.string(), name: z.string().optional() });
export type CompanyRef = z.infer<typeof CompanyRefSchema>;

const SearchBoardInputSchema = z.object({
  name: z.string(),
  url: z.string(),
  keyword: z.string().optional(),
  location: z.string().optional(),
  remote: z.string().optional(),
});
/** A search board the user adds: its search page, and the URL parameters that hold each filter. */
export type SearchBoardInput = z.infer<typeof SearchBoardInputSchema>;

const UserSearchBoardSchema = SearchBoardInputSchema.extend({ id: z.string() });

const SearchLinksSchema = z.object({
  keywords: z.array(z.string()),
  keyword: z.string(),
  remote: z.boolean(),
  links: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      url: z.string(),
      applied: z.array(z.string()),
      lastOpened: z.string().optional(),
      custom: SearchBoardInputSchema.optional(),
    }),
  ),
});
export type SearchLinks = z.infer<typeof SearchLinksSchema>;

const NeedsAttentionEntrySchema = z.object({
  careersUrl: z.string(),
  company: z.string(),
  message: z.string(),
  consecutiveFailures: z.number(),
});
export type NeedsAttentionEntry = z.infer<typeof NeedsAttentionEntrySchema>;

/** One row of the All companies view (`GET /api/companies/all`). */
const CompanyOverviewSchema = z.object({
  careersUrl: z.string(),
  name: z.string().optional(),
  tracked: z.boolean(),
  lastCheckedAt: z.string().nullable(),
  openPostings: z.number(),
  failure: z.object({ message: z.string(), consecutiveFailures: z.number() }).nullable(),
  /** The ATS connector's source (e.g. "greenhouse"), "browser", or "manual" (not auto-scanned). */
  method: z.string(),
});
export type CompanyOverview = z.infer<typeof CompanyOverviewSchema>;

/** A finished scan's outcome: counts plus the directory delta vs. the previous scan. */
const ScanRecordSchema = z.object({
  id: z.number(),
  kind: z.enum(["full", "incremental", "retry"]),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  postingsSeen: z.number().nullable(),
  companiesSeen: z.number().nullable(),
  newCompanies: z.array(CompanyRefSchema),
  removedCompanies: z.array(CompanyRefSchema),
});
export type ScanRecord = z.infer<typeof ScanRecordSchema>;

const CredentialSchema = z.object({ name: z.string(), jurisdictions: z.array(z.string()) });
export type Credential = z.infer<typeof CredentialSchema>;

const SkillProfileSchema = z.object({
  skills: z.array(z.string()),
  roleKeywords: z.array(z.string()),
  suggestedRoleKeywords: z.array(z.string()).optional(),
  categories: z.array(z.string()),
  yearsExperience: z.number().optional(),
  /** Skills-section items the dictionary doesn't know yet (offered as "add to dictionary"). */
  unknownSkills: z
    .array(z.object({ name: z.string(), category: z.string().optional() }))
    .optional(),
  /** Which resume parser built the profile. */
  parsedWith: z.enum(["keywords", "ai", "ai-fallback"]).optional(),
  /** Licenses the user holds, and where. */
  credentials: z.array(CredentialSchema).optional(),
  /** Licenses found on the last resume, for the user to confirm. */
  suggestedCredentials: z.array(CredentialSchema).optional(),
  /** Opt-in field packs the last resume has enough skills for (offered as "turn on"). */
  fieldPackSuggestions: z
    .array(z.object({ pack: z.string(), skills: z.array(z.string()) }))
    .optional(),
});
export type SkillProfile = z.infer<typeof SkillProfileSchema>;

const PackModeSchema = z.enum(["auto", "include", "exclude"]);
export type PackMode = z.infer<typeof PackModeSchema>;

// Mirrors `PackStatus` in src/domain/field-packs.ts.
const FieldPackSchema = z.object({
  id: z.string(),
  label: z.string(),
  optIn: z.boolean(),
  mode: PackModeSchema,
  active: z.boolean(),
  area: z.boolean(),
  reason: z.enum(["included", "excluded", "inferred", "available", "off"]),
  skillCount: z.number(),
  profileSkillCount: z.number(),
});
export type FieldPack = z.infer<typeof FieldPackSchema>;

// Mirrors the server's `readSettings` (src/server/app.ts): secret keys are reported by presence
// only, the feed URL is echoed back (not secret).
const ScorerModelOptionSchema = z.object({ id: z.string(), label: z.string(), note: z.string() });
export type ScorerModelOption = z.infer<typeof ScorerModelOptionSchema>;

const SettingsViewSchema = z.object({
  hasAnthropicKey: z.boolean(),
  scorerModel: z.string().nullable(),
  /** What a blank `scorerModel` resolves to, and the models the Settings picker offers. */
  defaultScorerModel: z.string(),
  scorerModels: z.array(ScorerModelOptionSchema),
  scorerProvider: z.string().nullable(),
  homeCountry: z.string().nullable(),
  scanFreshnessHours: z.string().nullable(),
  hasTheMuseKey: z.boolean(),
  feedUrl: z.string().nullable(),
  hasFeedKey: z.boolean(),
  /** "ai" adds a Claude pass to resume parsing (only when a key is set). */
  resumeParser: z.enum(["keywords", "ai"]),
});
export type SettingsView = z.infer<typeof SettingsViewSchema>;

// Mirrors the server's `WRITABLE_SETTINGS`. Secret keys (anthropicApiKey, theMuseApiKey, feedKey)
// are write-only; the server masks them on read.
export type SettingsUpdate = Partial<{
  anthropicApiKey: string;
  scorerModel: string;
  scorerProvider: string;
  homeCountry: string;
  scanFreshnessHours: string;
  theMuseApiKey: string;
  feedUrl: string;
  feedKey: string;
  resumeParser: "keywords" | "ai";
}>;

const ScanJobStateSchema = z.enum(["idle", "running", "done", "error"]);
export type ScanJobState = z.infer<typeof ScanJobStateSchema>;

/** Snapshot of the background scan, mirroring the server's `ScanJobStatus`. */
const ScanJobStatusSchema = z.object({
  state: ScanJobStateSchema,
  message: z.string().nullable(),
  current: z.number().nullable(),
  total: z.number().nullable(),
  count: z.number().nullable(),
  warnings: z.array(
    z.object({ source: z.string(), message: z.string(), careersUrl: z.string().optional() }),
  ),
  error: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  recent: z.array(z.string()),
});
export type ScanJobStatus = z.infer<typeof ScanJobStatusSchema>;

// Deep-score (LLM) — mirrors the server's ScoreStageCounts / CostEstimate / ScoreJobStatus.
const ScoreStageCountsSchema = z.object({
  inDb: z.number(),
  afterRemote: z.number(),
  afterHeuristic: z.number(),
  afterCap: z.number(),
  alreadyScoredSkipped: z.number(),
  triageTitles: z.number(),
  deepScored: z.number(),
  remotePenalized: z.number(),
});
export type ScoreStageCounts = z.infer<typeof ScoreStageCountsSchema>;

const CostEstimateSchema = z.object({
  triageTitles: z.number(),
  triageBatches: z.number(),
  deepScores: z.number(),
  triageUsd: z.number(),
  deepScoreUsd: z.number(),
  totalUsd: z.number(),
});
export type CostEstimate = z.infer<typeof CostEstimateSchema>;

const ScorePreviewSchema = z.object({
  counts: ScoreStageCountsSchema,
  estimate: CostEstimateSchema,
});
export type ScorePreview = z.infer<typeof ScorePreviewSchema>;

const ScoreJobStatusSchema = z.object({
  state: ScanJobStateSchema,
  message: z.string().nullable(),
  current: z.number().nullable(),
  total: z.number().nullable(),
  recent: z.array(z.string()),
  counts: ScoreStageCountsSchema.nullable(),
  estimate: CostEstimateSchema.nullable(),
  abortedOnLimit: z.boolean(),
  warnings: z.array(z.object({ source: z.string(), message: z.string() })),
  error: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type ScoreJobStatus = z.infer<typeof ScoreJobStatusSchema>;

/** Options a deep-score run accepts from the dashboard. */
export type ScoreOptions = { remoteOnly: boolean; limit: number; rescore: boolean };

const OkSchema = z.object({ ok: z.literal(true) });
const RemovedSchema = z.object({ removed: z.boolean() });
const VersionSchema = z.object({
  version: z.string(),
  behind: z.number().nullable(),
  updateAvailable: z.boolean(),
});
export type VersionInfo = z.infer<typeof VersionSchema>;

// Mirrors `UpdateJobStatus` in src/server/update-job.ts.
const UpdateJobStatusSchema = z.object({
  state: z.enum(["idle", "running", "restarting", "done", "error"]),
  step: z.enum(["pull", "install", "setup", "restart"]).nullable(),
  message: z.string().nullable(),
  log: z.array(z.string()),
  error: z.string().nullable(),
  filesChanged: z.boolean(),
  restart: z.enum(["automatic", "manual"]),
  manualCommand: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type UpdateJobStatus = z.infer<typeof UpdateJobStatusSchema>;

/** The `{ error }` message from a failed response body, or the status line when there isn't one. */
function messageError(res: Response, detail: unknown): Error {
  return new Error(
    detail && typeof detail === "object" && "error" in detail
      ? String((detail as { error: unknown }).error)
      : `${res.status} ${res.statusText}`,
  );
}

/** Read a failed response's body and turn it into an Error (see `messageError`). */
async function errorFrom(res: Response): Promise<Error> {
  return messageError(res, await res.json().catch(() => null));
}

export const APPLICATION_STATUSES = [
  "applied",
  "screened",
  "interviewed",
  "offered",
  "rejected",
  "ghosted",
  "withdrawn",
] as const;
const ApplicationStatusSchema = z.enum(APPLICATION_STATUSES);
export type ApplicationStatus = z.infer<typeof ApplicationStatusSchema>;
/** Statuses that end an application; only these can be archived (mirrors the server). */
export const CLOSED_STATUSES: readonly ApplicationStatus[] = ["rejected", "ghosted", "withdrawn"];

const ApplicationNoteSchema = z.object({
  id: z.number(),
  applicationId: z.number(),
  date: z.string(),
  content: z.string(),
});

const ApplicationSchema = z.object({
  id: z.number(),
  company: z.string(),
  role: z.string(),
  status: ApplicationStatusSchema,
  dateApplied: z.string(),
  url: z.string().nullable(),
  source: z.string().nullable(),
  salaryRange: z.string().nullable(),
  recruiter: z.string().nullable(),
  postingId: z.string().nullable(),
  archived: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
  notes: z.array(ApplicationNoteSchema),
});
export type Application = z.infer<typeof ApplicationSchema>;

const ApplicationCountsSchema = z.partialRecord(ApplicationStatusSchema, z.number());
const ApplicationStatsSchema = z.object({
  active: ApplicationCountsSchema,
  archived: ApplicationCountsSchema,
});
export type ApplicationStats = z.infer<typeof ApplicationStatsSchema>;

const DocumentMetaSchema = z.object({
  id: z.number(),
  applicationId: z.number(),
  name: z.string(),
  kind: z.enum(["note", "file"]),
  mime: z.string(),
  size: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DocumentMeta = z.infer<typeof DocumentMetaSchema>;
const NoteSchema = DocumentMetaSchema.extend({ kind: z.literal("note"), content: z.string() });
export type Note = z.infer<typeof NoteSchema>;

/** Note file extensions — mirrors the server's `isNoteName` (src/applications/documents.ts). */
export const NOTE_EXTENSION = /\.(md|markdown|txt)$/i;

/** URL of a document's raw bytes (opens inline for PDFs/images, downloads otherwise). */
export function documentRawUrl(applicationId: number, documentId: number): string {
  return `/api/applications/${applicationId}/documents/${documentId}/raw`;
}

/** Fields for creating/editing an application. `null` clears an optional field on edit. */
export type ApplicationInput = {
  company?: string;
  role?: string;
  dateApplied?: string;
  url?: string | null;
  source?: string | null;
  salaryRange?: string | null;
  recruiter?: string | null;
};
export type ApplicationFilters = {
  archived?: boolean;
  status?: ApplicationStatus;
  search?: string;
};

/**
 * Fetch `path` and validate the JSON body against `schema`. A non-2xx response throws with the
 * server's `error` message when present; a 2xx body that fails the schema throws a zod error,
 * turning silent client/server drift into a loud, first-request failure.
 */
async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  if (!res.ok) {
    const detail = await res.json().catch(() => null);
    const message =
      detail && typeof detail === "object" && "error" in detail
        ? String((detail as { error: unknown }).error)
        : `${res.status} ${res.statusText}`;
    throw new Error(message);
  }
  return schema.parse(await res.json());
}

export const api = {
  getMatches: (
    minScore: number,
    filters: MatchFilters = {},
    page: { sort?: MatchSort; offset?: number; limit?: number } = {},
  ) => {
    const params = new URLSearchParams({ minScore: String(minScore) });
    if (page.sort && page.sort !== "score") params.set("sort", page.sort);
    if (page.offset) params.set("offset", String(page.offset));
    if (page.limit !== undefined) params.set("limit", String(page.limit));
    if (filters.includeExpired) params.set("includeExpired", "true");
    if (filters.includeDismissed) params.set("includeDismissed", "true");
    if (filters.remoteOnly) params.set("remoteOnly", "true");
    if (filters.country) params.set("country", filters.country);
    if (filters.includeApplied) params.set("includeApplied", "true");
    if (filters.onlyApplied) params.set("onlyApplied", "true");
    if (filters.search) params.set("search", filters.search);
    if (filters.hideUnlicensed) params.set("hideUnlicensed", "true");
    return request(`/api/matches?${params}`, MatchPageSchema);
  },
  setMatchAction: (id: string, action: UserAction) =>
    request(`/api/matches/${encodeURIComponent(id)}/action`, OkSchema, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    }),
  clearMatchAction: (id: string) =>
    request(`/api/matches/${encodeURIComponent(id)}/action`, RemovedSchema, {
      method: "DELETE",
    }),
  getJobBoardFeeds: () => request("/api/job-board-feeds", z.array(JobBoardFeedSchema)),
  addJobBoardFeed: (url: string, name?: string) =>
    request("/api/job-board-feeds", z.array(JobBoardFeedSchema), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, name }),
    }),
  removeJobBoardFeed: (url: string) =>
    request(`/api/job-board-feeds?url=${encodeURIComponent(url)}`, RemovedSchema, {
      method: "DELETE",
    }),
  getCompanies: () => request("/api/companies", z.array(TrackedCompanySchema)),
  getSearchLinks: (opts: { keyword?: string; remote?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (opts.keyword !== undefined) params.set("keyword", opts.keyword);
    if (opts.remote !== undefined) params.set("remote", String(opts.remote));
    const query = params.toString();
    return request(`/api/search-links${query ? `?${query}` : ""}`, SearchLinksSchema);
  },
  markSearchLinkOpened: (id: string) =>
    request(`/api/search-links/${encodeURIComponent(id)}/opened`, z.object({ ok: z.boolean() }), {
      method: "POST",
    }),
  addSearchBoard: (board: SearchBoardInput) =>
    request("/api/search-links", UserSearchBoardSchema, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(board),
    }),
  updateSearchBoard: (id: string, board: SearchBoardInput) =>
    request(`/api/search-links/${encodeURIComponent(id)}`, UserSearchBoardSchema, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(board),
    }),
  removeSearchBoard: (id: string) =>
    request(`/api/search-links/${encodeURIComponent(id)}`, RemovedSchema, { method: "DELETE" }),
  getManualReviewCompanies: () =>
    request("/api/companies/manual-review", z.array(CompanyRefSchema)),
  getAllCompanies: () => request("/api/companies/all", z.array(CompanyOverviewSchema)),
  getNeedsAttention: () =>
    request("/api/companies/needs-attention", z.array(NeedsAttentionEntrySchema)),
  addCompany: (careersUrl: string, name?: string) =>
    request("/api/companies", z.array(TrackedCompanySchema), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ careersUrl, name }),
    }),
  removeCompany: (careersUrl: string) =>
    request(`/api/companies?url=${encodeURIComponent(careersUrl)}`, RemovedSchema, {
      method: "DELETE",
    }),
  getProfile: () => request("/api/profile", SkillProfileSchema.nullable()),
  getSettings: () => request("/api/settings", SettingsViewSchema),
  putSettings: (update: SettingsUpdate) =>
    request("/api/settings", SettingsViewSchema, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(update),
    }),
  uploadResume: (file: File) => {
    const form = new FormData();
    form.set("file", file);
    return request("/api/profile", SkillProfileSchema, { method: "POST", body: form });
  },
  updateProfileSkills: (skills: string[]) =>
    request("/api/profile/skills", SkillProfileSchema, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ skills }),
    }),
  updateCredentials: (credentials: Credential[]) =>
    request("/api/profile/credentials", SkillProfileSchema, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credentials }),
    }),
  updateRoleKeywords: (roleKeywords: string[]) =>
    request("/api/profile/role-keywords", SkillProfileSchema, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ roleKeywords }),
    }),
  getFieldPacks: () => request("/api/field-packs", z.array(FieldPackSchema)),
  setFieldPackMode: (id: string, mode: PackMode) =>
    request(`/api/field-packs/${encodeURIComponent(id)}`, z.array(FieldPackSchema), {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode }),
    }),
  getSkills: () => request("/api/skills", z.array(SkillSchema)),
  addSkill: (name: string, category?: string) =>
    request("/api/skills", z.array(SkillSchema), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, category }),
    }),
  removeSkill: (name: string) =>
    request(`/api/skills/${encodeURIComponent(name)}`, RemovedSchema, { method: "DELETE" }),
  getSkillAliases: () => request("/api/skills/aliases", z.array(SkillAliasSchema)),
  addSkillAlias: (alias: string, skill: string) =>
    request("/api/skills/aliases", z.array(SkillAliasSchema), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ alias, skill }),
    }),
  removeSkillAlias: (alias: string) =>
    request(`/api/skills/aliases/${encodeURIComponent(alias)}`, RemovedSchema, {
      method: "DELETE",
    }),
  // Start a background scan (or no-op if one is already running). Both 202 (started) and 409
  // (already running) carry the current job status, so neither is an error here. `scope` defaults
  // to "incremental" (skip companies checked recently); "full" re-visits every company.
  startScan: async (scope: "full" | "incremental" = "incremental"): Promise<ScanJobStatus> => {
    const res = await fetch("/api/scan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope }),
    });
    if (res.status === 202 || res.status === 409 || res.ok) {
      return ScanJobStatusSchema.parse(await res.json());
    }
    // e.g. 503 while job-hunter is updating itself, with an { error } message.
    throw await errorFrom(res);
  },
  // Same 202/409-both-ok semantics as startScan — either way the body is the current job status.
  retryFailedScan: async (): Promise<ScanJobStatus> => {
    const res = await fetch("/api/scan/retry-failed", { method: "POST" });
    if (res.status === 202 || res.status === 409 || res.ok) {
      return ScanJobStatusSchema.parse(await res.json());
    }
    // e.g. 503 while job-hunter is updating itself, with an { error } message.
    throw await errorFrom(res);
  },
  getScanStatus: () => request("/api/scan/status", ScanJobStatusSchema),
  getLatestScan: () => request("/api/scans/latest", ScanRecordSchema.nullable()),
  getVersion: () => request("/api/version", VersionSchema),
  getUpdateJobStatus: () => request("/api/update/status", UpdateJobStatusSchema),
  // Start updating job-hunter in place. 202 (started) and a 409 for "already updating" both carry
  // the job status; any other refusal (a scan is running, not a self-updatable install) throws its
  // { error } message.
  startUpdate: async (): Promise<UpdateJobStatus> => {
    const res = await fetch("/api/update", { method: "POST" });
    const body: unknown = await res.json().catch(() => null);
    const status = UpdateJobStatusSchema.safeParse(body);
    if ((res.status === 202 || res.status === 409) && status.success) return status.data;
    throw messageError(res, body);
  },
  // Deep-score with the LLM. `previewScore` is a synchronous dry-run (plan + cost, no LLM calls);
  // `startDeepScore` starts the single-flight background job (202/409 both carry the status).
  previewScore: (options: ScoreOptions) =>
    request("/api/score/preview", ScorePreviewSchema, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options),
    }),
  startDeepScore: async (options: ScoreOptions): Promise<ScoreJobStatus> => {
    const res = await fetch("/api/score", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(options),
    });
    if (res.status === 202 || res.status === 409) {
      return ScoreJobStatusSchema.parse(await res.json());
    }
    // A 400 (no key configured), a 503 (updating) or other error carries an { error } message.
    throw await errorFrom(res);
  },
  getScoreStatus: () => request("/api/score/status", ScoreJobStatusSchema),
  getApplications: (filters: ApplicationFilters = {}) => {
    const params = new URLSearchParams();
    if (filters.archived) params.set("archived", "true");
    if (filters.status) params.set("status", filters.status);
    if (filters.search) params.set("search", filters.search);
    const query = params.toString();
    return request(`/api/applications${query ? `?${query}` : ""}`, z.array(ApplicationSchema));
  },
  getApplicationStats: () => request("/api/applications/stats", ApplicationStatsSchema),
  createApplication: (input: ApplicationInput & { company: string; role: string }) =>
    request("/api/applications", ApplicationSchema, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    }),
  updateApplication: (
    id: number,
    patch: ApplicationInput & { status?: ApplicationStatus; statusDate?: string },
  ) =>
    request(`/api/applications/${id}`, ApplicationSchema, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }),
  addApplicationNote: (id: number, content: string) =>
    request(`/api/applications/${id}/notes`, ApplicationSchema, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content }),
    }),
  archiveApplication: (id: number) =>
    request(`/api/applications/${id}/archive`, ApplicationSchema, { method: "POST" }),
  unarchiveApplication: (id: number) =>
    request(`/api/applications/${id}/unarchive`, ApplicationSchema, { method: "POST" }),
  getDocuments: (applicationId: number) =>
    request(`/api/applications/${applicationId}/documents`, z.array(DocumentMetaSchema)),
  getNote: (applicationId: number, documentId: number) =>
    request(`/api/applications/${applicationId}/documents/${documentId}`, NoteSchema),
  createNote: (applicationId: number, name: string, content: string) =>
    request(`/api/applications/${applicationId}/documents`, NoteSchema, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, content }),
    }),
  updateNote: (applicationId: number, documentId: number, content: string) =>
    request(`/api/applications/${applicationId}/documents/${documentId}`, NoteSchema, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content }),
    }),
  removeDocument: (applicationId: number, documentId: number) =>
    request(`/api/applications/${applicationId}/documents/${documentId}`, RemovedSchema, {
      method: "DELETE",
    }),
  removeApplication: (id: number) =>
    request(`/api/applications/${id}`, RemovedSchema, { method: "DELETE" }),
};

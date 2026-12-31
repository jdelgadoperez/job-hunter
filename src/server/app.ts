import {
  type Application,
  type ApplicationPatch,
  type ApplicationStatus,
  isApplicationStatus,
  type NewApplication,
} from "@app/applications/model";
import { ApplicationError } from "@app/applications/store";
import {
  addBoardFeed,
  listBoardFeeds,
  removeBoardFeed,
} from "@app/discovery/feed/board-feed-settings";
import { scanMethod } from "@app/discovery/scan-method";
import { markSearchLinkOpened } from "@app/discovery/search-links";
import { isUnscrapableHost } from "@app/discovery/unscrapable";
import {
  addUserSearchBoard,
  allSearchBoards,
  removeUserSearchBoard,
  type UserSearchBoardInput,
  updateUserSearchBoard,
} from "@app/discovery/user-search-boards";
import { isPackMode } from "@app/domain/field-packs";
import { type Credential, normalizeCredentials } from "@app/domain/licenses";
import { normalizeSkill } from "@app/domain/normalize";
import type { SkillProfile } from "@app/domain/types";
import {
  fieldPackStatuses,
  setFieldPackMode,
  UnknownFieldPackError,
} from "@app/matching/field-pack-settings";
import { withLicenseChecks } from "@app/matching/license-check";
import {
  resolveHomeCountry,
  resolveProvider,
  settingsWithEnvKey,
} from "@app/matching/resolve-settings";
import { DEFAULT_SCORE_LIMIT } from "@app/matching/score-defaults";
import { searchLinksView } from "@app/matching/search-links-settings";
import {
  ANTHROPIC_KEY_SETTING,
  FEED_KEY_SETTING,
  FEED_URL_SETTING,
  HOME_COUNTRY_SETTING,
  MODEL_SETTING,
  PROVIDER_SETTING,
  RESUME_PARSER_SETTING,
  SCAN_FRESHNESS_SETTING,
  THE_MUSE_KEY_SETTING,
} from "@app/matching/settings-keys";
import { errorMessage } from "@app/net/error-message";
import { detectHomeCountry } from "@app/profile/detect-home-country";
import { readResumeBuffer } from "@app/profile/read-resume";
import { MATCH_SORTS } from "@app/storage/repository";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { DEFAULT_MATCH_PAGE, MAX_MATCH_PAGE, pageMatches, queryInt } from "./match-page";
import { NoApiKeyError } from "./score-runner";
import type { ScoreRunOptions, ServerDeps } from "./types";

// The Airtable directory URL is a fixed community resource (see `resolveShareUrl`), not user
// config, so it's intentionally absent from the settings API.

/** Settings shape returned to clients — secret keys are never echoed back, only their presence. */
function readSettings(repo: ServerDeps["repo"]) {
  // The active provider's model picker: its default and suggested models. Display only — the
  // `scorerModel` setting still accepts any model ID.
  const provider = resolveProvider(repo);
  return {
    // Resolve through the env fallback so the client's "deep-score available?" signal matches what
    // the score-runner actually sees (it uses settingsWithEnvKey too): a user with only the
    // ANTHROPIC_API_KEY env var set should read hasAnthropicKey: true.
    hasAnthropicKey: Boolean(settingsWithEnvKey(repo).getSetting(ANTHROPIC_KEY_SETTING)?.trim()),
    scorerModel: repo.getSetting(MODEL_SETTING) ?? null,
    defaultScorerModel: provider.defaultModel,
    scorerModels: provider.models,
    scorerProvider: repo.getSetting(PROVIDER_SETTING) ?? null,
    homeCountry: repo.getSetting(HOME_COUNTRY_SETTING) ?? null,
    scanFreshnessHours: repo.getSetting(SCAN_FRESHNESS_SETTING) ?? null,
    hasTheMuseKey: Boolean(repo.getSetting(THE_MUSE_KEY_SETTING)?.trim()),
    // Remote feed: the URL is shown back (not secret); the anon key is write-only (presence only).
    feedUrl: repo.getSetting(FEED_URL_SETTING) ?? null,
    hasFeedKey: Boolean(repo.getSetting(FEED_KEY_SETTING)?.trim()),
    // "ai" turns on Claude resume parsing (used only when an API key is set too).
    resumeParser: repo.getSetting(RESUME_PARSER_SETTING) === "ai" ? "ai" : "keywords",
  };
}

// Writable settings keys, mapped from request-body field → settings key. Secret keys (the LLM API
// key, The Muse lead-source key) are included here write-only; reads go through `readSettings`,
// which masks them and reports only their presence.
const WRITABLE_SETTINGS: Record<string, string> = {
  anthropicApiKey: ANTHROPIC_KEY_SETTING,
  scorerModel: MODEL_SETTING,
  scorerProvider: PROVIDER_SETTING,
  homeCountry: HOME_COUNTRY_SETTING,
  scanFreshnessHours: SCAN_FRESHNESS_SETTING,
  theMuseApiKey: THE_MUSE_KEY_SETTING,
  feedUrl: FEED_URL_SETTING,
  feedKey: FEED_KEY_SETTING,
  resumeParser: RESUME_PARSER_SETTING,
};

const SEARCH_BOARD_SHAPE =
  'expected { "name": string, "url": string, "keyword"?: string, "location"?: string, "remote"?: string }';

/** A request body as a search board, or undefined when a field is missing or not a string. */
function searchBoardInput(body: unknown): UserSearchBoardInput | undefined {
  const { name, url, ...rest } = (body ?? {}) as Record<string, unknown>;
  if (typeof name !== "string" || typeof url !== "string") return undefined;
  const input: UserSearchBoardInput = { name, url };
  for (const field of ["keyword", "location", "remote"] as const) {
    const value = rest[field];
    if (value === undefined) continue;
    if (typeof value !== "string") return undefined;
    input[field] = value;
  }
  return input;
}

// Cap resume uploads so a runaway or malicious request can't read an unbounded file into memory
// and OOM the process. 10MB is generous for any real resume (PDF/docx). Enforced both via the
// declared Content-Length (cheap, pre-read) and the actual decoded file size (the spoof-proof check).
const MAX_RESUME_BYTES = 10 * 1024 * 1024;

// Refusal for scans/scores while an update runs: `npm install` swaps node_modules under the live
// process, so a lazily imported module (Playwright mid-scan) could load half-updated code.
const UPDATE_IN_PROGRESS =
  "job-hunter is being updated. Try again once it has restarted on the new version.";

// The server binds to loopback and has no authentication, so it trusts that every request
// originates from this machine. A `Host` header naming anything other than loopback means the
// request was routed here under a different name — the signature of a DNS-rebinding attack, where
// a page the user visits points its own domain at 127.0.0.1 to reach this local API. Reject those.
// Requests with no `Host` header (e.g. curl/HTTP-1.0) are allowed; only browsers send one.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLoopbackHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  return LOOPBACK_HOSTS.has(hostHeader.replace(/:\d+$/, "").toLowerCase());
}

// The Host check stops DNS rebinding, but not a page on another site sending a "simple" request
// (a POST with a text/plain or form body needs no CORS preflight) straight to 127.0.0.1: the
// browser hides the response, yet the write still happens. Browsers send `Origin` on every
// cross-origin write and `Sec-Fetch-Site` on modern requests, so a write is refused unless its
// `Origin` is this server's own origin (host and port equal the `Host` header). That also shuts out
// other local apps on other loopback ports. The Vite dev proxy keeps the browser's `Host`, so dev
// writes stay same-origin. Requests with neither header (the CLI, curl, scripts) are unaffected.
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function isCrossSiteWrite(req: {
  method: string;
  origin: string | undefined;
  fetchSite: string | undefined;
  host: string | undefined;
}): boolean {
  if (SAFE_METHODS.has(req.method.toUpperCase())) return false;
  if (req.fetchSite?.toLowerCase() === "cross-site") return true;
  if (req.origin === undefined) return false;
  let host: string;
  try {
    const url = new URL(req.origin); // "null" (sandboxed frames, file://) throws: refused
    if (url.protocol !== "http:" && url.protocol !== "https:") return true;
    host = url.host;
  } catch {
    return true;
  }
  // No Host header (HTTP/1.0 clients): fall back to "any loopback origin".
  if (!req.host) return !isLoopbackHost(host);
  return host.toLowerCase() !== req.host.toLowerCase();
}

/**
 * Build the local web app: a read API over the `Repository`, a streaming `POST /api/scan`, and
 * settings/resume writes. All dependencies are injected (`ServerDeps`) so every route handler is
 * unit-tested against an in-memory repo and a fake scan runner — no listening server, browser, or
 * network. The production listener and the real scan pipeline live in `serve.ts` (smoke-only).
 */
export function createApp(deps: ServerDeps): Hono {
  const {
    repo,
    jobs,
    runScanForScope,
    retryFailedScan,
    scoreJobs,
    createScoreRun,
    previewScore,
    buildProfileFromText,
    getUpdateStatus,
    updateJobs,
    createUpdateRun,
  } = deps;
  const app = new Hono();

  // Defense-in-depth against DNS rebinding: only serve requests addressed to a loopback host.
  app.use("*", async (c, next) => {
    if (!isLoopbackHost(c.req.header("host"))) return c.json({ error: "forbidden host" }, 403);
    await next();
  });

  // CSRF guard: refuse writes a browser sent from another site (see isCrossSiteWrite).
  app.use("/api/*", async (c, next) => {
    const crossSite = isCrossSiteWrite({
      method: c.req.method,
      origin: c.req.header("origin"),
      fetchSite: c.req.header("sec-fetch-site"),
      host: c.req.header("host"),
    });
    if (crossSite) return c.json({ error: "cross-site request refused" }, 403);
    await next();
  });

  app.get("/api/health", (c) => c.json({ ok: true }));

  // Installed version + whether the remote has newer commits (drives the "update available" nudge).
  app.get("/api/version", async (c) => c.json(await getUpdateStatus()));

  app.get("/api/matches", (c) => {
    const raw = c.req.query("minScore");
    const parsed = raw === undefined ? 0 : Number(raw);
    const minScore = Number.isFinite(parsed) ? parsed : 0;
    const country = c.req.query("country") || undefined;
    const search = c.req.query("search") || undefined;
    const sortParam = c.req.query("sort");
    const sort = MATCH_SORTS.find((s) => s === sortParam) ?? "score";
    const matches = repo.listScoredPostings(minScore, {
      sort,
      includeExpired: c.req.query("includeExpired") === "true",
      includeDismissed: c.req.query("includeDismissed") === "true",
      remoteOnly: c.req.query("remoteOnly") === "true",
      country,
      includeApplied: c.req.query("includeApplied") === "true",
      onlyApplied: c.req.query("onlyApplied") === "true",
      search,
    });
    // Each match carries the license its posting asks for (if any) and whether the user holds it.
    const credentials = repo.getLatestProfile()?.credentials ?? [];
    const checked = withLicenseChecks(
      matches,
      credentials,
      c.req.query("hideUnlicensed") === "true",
    );
    return c.json(
      pageMatches(checked, {
        offset: queryInt(c.req.query("offset"), 0, Number.MAX_SAFE_INTEGER),
        limit: queryInt(c.req.query("limit"), DEFAULT_MATCH_PAGE, MAX_MATCH_PAGE),
        ...(country ? { country } : {}),
      }),
    );
  });

  // Save or dismiss a match; DELETE clears the action. The id is the posting id.
  app.put("/api/matches/:id/action", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { action?: unknown } | null;
    if (body?.action !== "saved" && body?.action !== "dismissed" && body?.action !== "applied") {
      return c.json({ error: 'expected { "action": "saved" | "dismissed" | "applied" }' }, 400);
    }
    repo.setUserAction(c.req.param("id"), body.action);
    return c.json({ ok: true });
  });

  app.delete("/api/matches/:id/action", (c) => {
    return c.json({ removed: repo.clearUserAction(c.req.param("id")) });
  });

  registerApplicationRoutes(app, repo);

  // Job-board RSS/Atom feeds the user added (read on local scans only).
  app.get("/api/job-board-feeds", (c) => c.json(listBoardFeeds(repo)));

  app.post("/api/job-board-feeds", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { url?: unknown; name?: unknown } | null;
    if (typeof body?.url !== "string") {
      return c.json({ error: 'expected { "url": string, "name"?: string }' }, 400);
    }
    try {
      const feeds = addBoardFeed(repo, {
        url: body.url,
        ...(typeof body.name === "string" ? { name: body.name } : {}),
      });
      return c.json(feeds, 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.delete("/api/job-board-feeds", (c) => {
    const url = c.req.query("url");
    if (!url) return c.json({ error: "expected ?url=" }, 400);
    return c.json({ removed: removeBoardFeed(repo, url) });
  });

  // Boards job-hunter can't read, as search links with the user's filters filled in. The user's
  // browser opens them; the server never requests these boards.
  app.get("/api/search-links", (c) => {
    const remote = c.req.query("remote");
    return c.json(
      searchLinksView(repo, repo.getLatestProfile(), {
        ...(c.req.query("keyword") !== undefined ? { keyword: c.req.query("keyword") } : {}),
        ...(remote === "true" || remote === "false" ? { remote: remote === "true" } : {}),
      }),
    );
  });

  app.post("/api/search-links/:id/opened", (c) => {
    if (!markSearchLinkOpened(repo, c.req.param("id"), allSearchBoards(repo))) {
      return c.json({ error: "unknown board" }, 404);
    }
    return c.json({ ok: true });
  });

  // Boards the user adds to that list. Only the text is checked; the URL is never requested.
  app.post("/api/search-links", async (c) => {
    const input = searchBoardInput(await c.req.json().catch(() => null));
    if (!input) return c.json({ error: SEARCH_BOARD_SHAPE }, 400);
    try {
      return c.json(addUserSearchBoard(repo, input), 201);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.put("/api/search-links/:id", async (c) => {
    const input = searchBoardInput(await c.req.json().catch(() => null));
    if (!input) return c.json({ error: SEARCH_BOARD_SHAPE }, 400);
    try {
      const board = updateUserSearchBoard(repo, c.req.param("id"), input);
      return board ? c.json(board) : c.json({ error: "not one of your boards" }, 404);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.delete("/api/search-links/:id", (c) =>
    c.json({ removed: removeUserSearchBoard(repo, c.req.param("id")) }),
  );

  app.get("/api/companies", (c) => c.json(repo.listTrackedCompanies()));

  // Directory companies we don't auto-scan (LinkedIn/Indeed/…) — surfaced so the user can review
  // them by hand rather than silently losing them.
  app.get("/api/companies/manual-review", (c) =>
    c.json(
      repo.listDirectoryCompanies().filter((company) => isUnscrapableHost(company.careersUrl)),
    ),
  );

  // Every company the engine knows about (directory snapshot + tracked), with how each is scanned,
  // when it was last checked, its open-posting count, and its latest failure.
  app.get("/api/companies/all", (c) =>
    c.json(
      repo.listAllCompanies().map(({ postingSource, ...company }) => ({
        ...company,
        method: scanMethod(company.careersUrl, postingSource),
      })),
    ),
  );

  // Companies with repeated per-company scan failures (>=5 consecutive), for the dashboard's
  // "needs attention" surface.
  app.get("/api/companies/needs-attention", (c) => c.json(repo.listNeedsAttention()));

  // Track a company by its careers-page URL. Validated as an http(s) URL so a typo doesn't become
  // a phantom lead. Upserts by URL; returns the updated list.
  app.post("/api/companies", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      careersUrl?: unknown;
      name?: unknown;
    } | null;
    if (!body || typeof body.careersUrl !== "string") {
      return c.json({ error: 'expected { "careersUrl": string, "name"?: string }' }, 400);
    }
    const careersUrl = body.careersUrl.trim();
    let parsed: URL;
    try {
      parsed = new URL(careersUrl);
    } catch {
      return c.json({ error: "careersUrl must be a valid URL" }, 400);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return c.json({ error: "careersUrl must start with http:// or https://" }, 400);
    }
    const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : undefined;
    repo.addTrackedCompany(careersUrl, name);
    return c.json(repo.listTrackedCompanies(), 201);
  });

  // Stop tracking a company. The URL goes in a query param since careers URLs contain slashes.
  app.delete("/api/companies", (c) => {
    const url = c.req.query("url");
    if (!url) return c.json({ error: "missing url query param" }, 400);
    return c.json({ removed: repo.removeTrackedCompany(url) });
  });

  app.get("/api/profile", (c) => c.json(repo.getLatestProfile() ?? null));

  app.get("/api/settings", (c) => c.json(readSettings(repo)));

  app.put("/api/settings", async (c) => {
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "expected a JSON object body" }, 400);
    }
    if (typeof body !== "object" || body === null) {
      return c.json({ error: "expected a JSON object body" }, 400);
    }
    for (const [field, key] of Object.entries(WRITABLE_SETTINGS)) {
      const value = body[field];
      if (value === undefined) continue;
      if (typeof value !== "string") {
        return c.json({ error: `"${field}" must be a string` }, 400);
      }
      repo.setSetting(key, value.trim());
    }
    return c.json(readSettings(repo));
  });

  app.post("/api/profile", async (c) => {
    // Parsing a resume lazily imports pdf/docx readers, which must not load from a changing tree.
    if (updateJobs.isBusy()) return c.json({ error: UPDATE_IN_PROGRESS }, 503);
    let resumeText: string;
    const contentType = c.req.header("content-type") ?? "";
    // Reject early on the declared size before reading the body into memory.
    const declaredLength = Number(c.req.header("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESUME_BYTES) {
      return c.json({ error: "resume exceeds the 10MB limit" }, 413);
    }
    try {
      if (contentType.includes("multipart/form-data")) {
        const body = await c.req.parseBody();
        const file = body.file;
        if (!(file instanceof File)) {
          return c.json({ error: 'expected a "file" upload field' }, 400);
        }
        if (file.size > MAX_RESUME_BYTES) {
          return c.json({ error: "resume exceeds the 10MB limit" }, 413);
        }
        const ext = `.${file.name.split(".").pop()?.toLowerCase() ?? ""}`;
        resumeText = await readResumeBuffer(new Uint8Array(await file.arrayBuffer()), ext);
      } else {
        const body = (await c.req.json()) as { resumeText?: unknown };
        if (typeof body.resumeText !== "string" || body.resumeText.trim() === "") {
          return c.json({ error: 'expected { "resumeText": string }' }, 400);
        }
        resumeText = body.resumeText;
      }
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
    // Role keywords and categories aren't in the resume, so carry them over from the current
    // profile instead of wiping what the user set on the Skills page.
    const current = repo.getLatestProfile();
    const built = await buildProfileFromText(resumeText);
    const profile: SkillProfile = {
      ...built,
      roleKeywords: current?.roleKeywords.length ? current.roleKeywords : built.roleKeywords,
      categories: current?.categories.length ? current.categories : built.categories,
      ...(current?.credentials ? { credentials: current.credentials } : {}),
    };
    repo.saveProfile(profile);
    const detected = detectHomeCountry(resumeText, resolveHomeCountry(repo));
    if (detected !== undefined) repo.setSetting(HOME_COUNTRY_SETTING, detected);
    return c.json(profile);
  });

  // Replace the profile's skill list directly (manual edits from the UI), preserving the rest of
  // the profile. Skills are normalized + de-duplicated so they match the scorer's expectations.
  app.put("/api/profile/skills", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { skills?: unknown } | null;
    if (!body || !Array.isArray(body.skills) || !body.skills.every((s) => typeof s === "string")) {
      return c.json({ error: 'expected { "skills": string[] }' }, 400);
    }
    const skills = [...new Set((body.skills as string[]).map(normalizeSkill).filter(Boolean))];
    const current = repo.getLatestProfile();
    const profile: SkillProfile = {
      roleKeywords: current?.roleKeywords ?? [],
      categories: current?.categories ?? [],
      ...current,
      skills,
    };
    repo.saveProfile(profile);
    return c.json(profile);
  });

  // Replace the profile's role keywords (job-title words such as "platform" or "backend"). The
  // heuristic scorer gives title credit for each one found in a posting's title.
  app.put("/api/profile/role-keywords", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { roleKeywords?: unknown } | null;
    const raw = body?.roleKeywords;
    if (!Array.isArray(raw) || !raw.every((k) => typeof k === "string")) {
      return c.json({ error: 'expected { "roleKeywords": string[] }' }, 400);
    }
    const roleKeywords = [
      ...new Set(
        (raw as string[]).map((k) => k.trim().toLowerCase().replace(/\s+/g, " ")).filter(Boolean),
      ),
    ];
    const current = repo.getLatestProfile();
    const profile: SkillProfile = {
      skills: current?.skills ?? [],
      categories: current?.categories ?? [],
      ...current,
      roleKeywords,
    };
    repo.saveProfile(profile);
    return c.json(profile);
  });

  // Replace the profile's licenses: [{ name, jurisdictions }], jurisdictions as names or codes.
  app.put("/api/profile/credentials", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { credentials?: unknown } | null;
    let credentials: Credential[];
    try {
      credentials = normalizeCredentials(body?.credentials);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
    const current = repo.getLatestProfile();
    if (!current) return c.json({ error: "No profile yet. Upload a resume first." }, 400);
    const held = new Set(credentials.map((cred) => cred.name));
    const suggested = (current?.suggestedCredentials ?? []).filter((s) => !held.has(s.name));
    const { credentials: _old, suggestedCredentials: _oldSuggested, ...rest } = current;
    const profile: SkillProfile = {
      ...rest,
      ...(credentials.length > 0 ? { credentials } : {}),
      ...(suggested.length > 0 ? { suggestedCredentials: suggested } : {}),
    };
    repo.saveProfile(profile);
    return c.json(profile);
  });

  // The skill dictionary the resume parser recognizes (seeded taxonomy + user additions).
  app.get("/api/skills", (c) => c.json(repo.listSkills()));

  app.post("/api/skills", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown;
      category?: unknown;
    } | null;
    if (!body || typeof body.name !== "string") {
      return c.json({ error: 'expected { "name": string, "category"?: string }' }, 400);
    }
    const name = normalizeSkill(body.name);
    if (!name) return c.json({ error: "skill name is empty" }, 400);
    const category =
      typeof body.category === "string" && body.category.trim() ? body.category.trim() : "other";
    repo.addSkill(name, category);
    return c.json(repo.listSkills(), 201);
  });

  // Field packs: the dictionary grouped by field, each auto / include / exclude.
  app.get("/api/field-packs", (c) => c.json(fieldPackStatuses(repo)));

  app.put("/api/field-packs/:id", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { mode?: unknown } | null;
    if (!body || !isPackMode(body.mode)) {
      return c.json({ error: 'expected { "mode": "auto" | "include" | "exclude" }' }, 400);
    }
    try {
      return c.json(setFieldPackMode(repo, c.req.param("id"), body.mode));
    } catch (error) {
      if (error instanceof UnknownFieldPackError) return c.json({ error: error.message }, 404);
      throw error;
    }
  });

  // Aliases: other spellings that map to a dictionary skill ("k8s" → "kubernetes").
  app.get("/api/skills/aliases", (c) => c.json(repo.listSkillAliases()));

  app.post("/api/skills/aliases", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      alias?: unknown;
      skill?: unknown;
    } | null;
    if (!body || typeof body.alias !== "string" || typeof body.skill !== "string") {
      return c.json({ error: 'expected { "alias": string, "skill": string }' }, 400);
    }
    try {
      repo.addSkillAlias(body.alias, body.skill);
    } catch (error) {
      return c.json({ error: errorMessage(error) }, 400);
    }
    return c.json(repo.listSkillAliases(), 201);
  });

  app.delete("/api/skills/aliases/:alias", (c) => {
    const removed = repo.removeSkillAlias(c.req.param("alias"));
    return c.json({ removed });
  });

  app.delete("/api/skills/:name", (c) => {
    const removed = repo.removeSkill(normalizeSkill(c.req.param("name")));
    return c.json({ removed });
  });

  // Start a background scan (single-flight). 202 when started, 409 if one is already running.
  // Either way the body is the current job status, so the client can begin polling immediately.
  app.post("/api/scan", async (c) => {
    if (updateJobs.isBusy()) return c.json({ error: UPDATE_IN_PROGRESS }, 503);
    const scope = await parseScanScope(c);
    const started = jobs.start(runScanForScope(scope));
    return c.json(jobs.getStatus(), started ? 202 : 409);
  });

  // Rescan only the companies currently in the "needs attention" list (>=5 consecutive failures).
  // Same single-flight 202/409 contract as POST /api/scan.
  app.post("/api/scan/retry-failed", (c) => {
    if (updateJobs.isBusy()) return c.json({ error: UPDATE_IN_PROGRESS }, 503);
    const started = jobs.start(retryFailedScan);
    return c.json(jobs.getStatus(), started ? 202 : 409);
  });

  app.get("/api/scan/status", (c) => c.json(jobs.getStatus()));

  // The most recently completed scan: counts plus the directory diff (new/removed companies).
  app.get("/api/scans/latest", (c) => c.json(repo.getLatestScan() ?? null));

  // Deep-score with the LLM. `preview` is a synchronous dry-run (plan + cost, no LLM calls); the
  // POST starts a single-flight background job; status is polled like the scan job. All three
  // require an Anthropic key — a missing key returns 400 rather than starting.
  app.post("/api/score/preview", async (c) => {
    const options = await parseScoreOptions(c);
    try {
      const result = await previewScore(options);
      return c.json({ counts: result.counts, estimate: result.estimate });
    } catch (error) {
      if (error instanceof NoApiKeyError) return c.json({ error: error.message }, 400);
      return c.json({ error: errorMessage(error) }, 400);
    }
  });

  app.post("/api/score", async (c) => {
    if (updateJobs.isBusy()) return c.json({ error: UPDATE_IN_PROGRESS }, 503);
    if (!repoHasAnthropicKey(repo)) {
      return c.json({ error: new NoApiKeyError().message }, 400);
    }
    const options = await parseScoreOptions(c);
    const started = scoreJobs.start(createScoreRun(options));
    return c.json(scoreJobs.getStatus(), started ? 202 : 409);
  });

  app.get("/api/score/status", (c) => c.json(scoreJobs.getStatus()));

  // Update job-hunter in place by running update.sh / update.ps1 in the background (single-flight,
  // 202 started / 409 already running or a scan/score in flight / 400 not a self-updatable
  // install). Status is polled like the scan job. Local `serve` only; the hosted backend has no
  // equivalent route. The cross-site guard above keeps other web pages from triggering it.
  app.post("/api/update", (c) => {
    if (jobs.isRunning() || scoreJobs.isRunning()) {
      return c.json(
        { error: "A scan or deep-score is running. Wait for it to finish, then update." },
        409,
      );
    }
    const runner = createUpdateRun();
    if (!runner) {
      return c.json(
        { error: "This install can't update itself. Update it the way you installed it." },
        400,
      );
    }
    const started = updateJobs.start(runner);
    return c.json(updateJobs.getStatus(), started ? 202 : 409);
  });

  app.get("/api/update/status", (c) => c.json(updateJobs.getStatus()));

  return app;
}

/** The request body as a JSON object, or null when it's missing, malformed, or not an object. */
async function readJsonObject(c: {
  req: { json: () => Promise<unknown> };
}): Promise<Record<string, unknown> | null> {
  const body = await c.req.json().catch(() => null);
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

/** Whether a deep-score is possible: an Anthropic key is set (stored or via the env fallback). */
function repoHasAnthropicKey(repo: ServerDeps["repo"]): boolean {
  return Boolean(settingsWithEnvKey(repo).getSetting(ANTHROPIC_KEY_SETTING)?.trim());
}

/**
 * Parse deep-score options from the request body. `remoteOnly` defaults false; `limit` defaults to
 * `DEFAULT_SCORE_LIMIT` and is clamped to a positive integer. A malformed body is treated as "use
 * defaults" rather than an error, since both fields are optional.
 */
async function parseScoreOptions(c: {
  req: { json: () => Promise<unknown> };
}): Promise<ScoreRunOptions> {
  const record = (await readJsonObject(c)) ?? {};
  const remoteOnly = record.remoteOnly === true;
  const rescore = record.rescore === true;
  const rawLimit = Number(record.limit);
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : DEFAULT_SCORE_LIMIT;
  return { remoteOnly, limit, rescore };
}

/** Parse the scan scope from the request body. Defaults to `"incremental"`; only `"full"` overrides
 *  it. A malformed body or unknown value uses the default. */
async function parseScanScope(c: {
  req: { json: () => Promise<unknown> };
}): Promise<"full" | "incremental"> {
  const record = (await readJsonObject(c)) ?? {};
  return record.scope === "full" ? "full" : "incremental";
}

const APPLICATION_TEXT_FIELDS = [
  "company",
  "role",
  "dateApplied",
  "url",
  "source",
  "salaryRange",
  "recruiter",
] as const;

/**
 * Pick the editable application fields out of a request body. Each present field must be a string
 * (or null, to clear an optional one); anything else is a 400. Unknown keys are ignored.
 */
function readApplicationFields(
  body: Record<string, unknown>,
): { ok: true; fields: ApplicationPatch } | { ok: false; error: string } {
  const fields: ApplicationPatch = {};
  for (const key of APPLICATION_TEXT_FIELDS) {
    const value = body[key];
    if (value === undefined) continue;
    if (value === null && key !== "company" && key !== "role" && key !== "dateApplied") {
      fields[key] = null;
      continue;
    }
    if (typeof value !== "string") return { ok: false, error: `"${key}" must be a string` };
    fields[key] = value;
  }
  return { ok: true, fields };
}

/** Application tracking: CRUD + status transitions + notes + documents, over `repo.applications`. */
function registerApplicationRoutes(app: Hono, repo: ServerDeps["repo"]): void {
  const store = repo.applications;
  const notFound = { error: "application not found" };

  // Domain validation failures (bad date, empty name, illegal archive) are the caller's fault.
  // Anything else gets Hono's default treatment (an HTTPException's own response, else a 500).
  app.onError((error, c) => {
    if (error instanceof ApplicationError) return c.json({ error: error.message }, 400);
    if (error instanceof HTTPException) return error.getResponse();
    console.error(error);
    return c.text("Internal Server Error", 500);
  });

  const findApp = (raw: string): Application | undefined => {
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 ? store.get(id) : undefined;
  };

  app.get("/api/applications", (c) => {
    const rawStatus = c.req.query("status");
    if (rawStatus !== undefined && !isApplicationStatus(rawStatus)) {
      return c.json({ error: `unknown status: ${rawStatus}` }, 400);
    }
    const status: ApplicationStatus | undefined = rawStatus;
    const search = c.req.query("search")?.trim();
    if (search) return c.json(store.search(search));
    return c.json(
      store.list({
        archived: c.req.query("archived") === "true",
        ...(status ? { status } : {}),
      }),
    );
  });

  app.get("/api/applications/stats", (c) =>
    c.json({
      active: store.countsByStatus(),
      archived: store.countsByStatus({ archived: true }),
    }),
  );

  app.get("/api/applications/:id", (c) => {
    const found = findApp(c.req.param("id"));
    return found ? c.json(found) : c.json(notFound, 404);
  });

  // A `postingId` links the match; the store marks it applied so it leaves the default matches list.
  app.post("/api/applications", async (c) => {
    const body = await readJsonObject(c);
    if (!body) return c.json({ error: "expected a JSON object body" }, 400);
    const read = readApplicationFields(body);
    if (!read.ok) return c.json({ error: read.error }, 400);
    const { company, role, ...rest } = read.fields;
    if (typeof company !== "string" || typeof role !== "string") {
      return c.json({ error: '"company" and "role" are required' }, 400);
    }
    const { postingId } = body;
    if (postingId !== undefined && typeof postingId !== "string") {
      return c.json({ error: '"postingId" must be a string' }, 400);
    }
    const input: NewApplication = { company, role, ...rest, postingId: postingId ?? null };
    return c.json(store.add(input), 201);
  });

  // Edit fields and/or move status in one call. A status change is logged as a dated note
  // (`statusDate`, default today), exactly like the CLI's `app status`.
  app.patch("/api/applications/:id", async (c) => {
    const found = findApp(c.req.param("id"));
    if (!found) return c.json(notFound, 404);
    const body = await readJsonObject(c);
    if (!body) return c.json({ error: "expected a JSON object body" }, 400);
    const read = readApplicationFields(body);
    if (!read.ok) return c.json({ error: read.error }, 400);
    const { status, statusDate } = body;
    if (status !== undefined && !isApplicationStatus(status)) {
      return c.json({ error: `unknown status: ${String(status)}` }, 400);
    }
    if (statusDate !== undefined && typeof statusDate !== "string") {
      return c.json({ error: '"statusDate" must be a string' }, 400);
    }
    const updated = repo.transaction(() => {
      const edited = store.update(found.id, read.fields);
      return status === undefined ? edited : store.setStatus(found.id, status, statusDate);
    });
    return c.json(updated);
  });

  app.post("/api/applications/:id/notes", async (c) => {
    const found = findApp(c.req.param("id"));
    if (!found) return c.json(notFound, 404);
    const body = await readJsonObject(c);
    const { content, date } = body ?? {};
    if (typeof content !== "string") {
      return c.json({ error: 'expected { "content": string, "date"?: string }' }, 400);
    }
    if (date !== undefined && typeof date !== "string") {
      return c.json({ error: '"date" must be a string' }, 400);
    }
    store.addNote(found.id, content, date);
    return c.json(store.get(found.id), 201);
  });

  app.post("/api/applications/:id/archive", (c) => {
    const found = findApp(c.req.param("id"));
    return found ? c.json(store.archive(found.id)) : c.json(notFound, 404);
  });

  app.post("/api/applications/:id/unarchive", (c) => {
    const found = findApp(c.req.param("id"));
    return found ? c.json(store.unarchive(found.id)) : c.json(notFound, 404);
  });

  // Delete an application; the store also un-marks a linked match so it doesn't dangle.
  app.delete("/api/applications/:id", (c) => {
    const found = findApp(c.req.param("id"));
    if (!found) return c.json(notFound, 404);
    store.remove(found.id);
    return c.json({ removed: true });
  });

  // --- Documents (notes in the DB, other files under the data dir's docs/ folder) ---

  const docNotFound = { error: "document not found" };

  app.get("/api/applications/:id/documents", (c) => {
    const found = findApp(c.req.param("id"));
    return found ? c.json(repo.documents.list(found.id)) : c.json(notFound, 404);
  });

  // Create (or replace, by name) a markdown note.
  app.post("/api/applications/:id/documents", async (c) => {
    const found = findApp(c.req.param("id"));
    if (!found) return c.json(notFound, 404);
    const { name, content } = (await readJsonObject(c)) ?? {};
    if (typeof name !== "string" || typeof content !== "string") {
      return c.json({ error: 'expected { "name": string, "content": string }' }, 400);
    }
    return c.json(repo.documents.saveNote(found.id, name, content), 201);
  });

  // A note with its content; a file's metadata (its bytes come from /raw).
  app.get("/api/applications/:id/documents/:docId", (c) => {
    const found = findApp(c.req.param("id"));
    const docId = Number(c.req.param("docId"));
    const meta = found && repo.documents.get(found.id, docId);
    if (!found || !meta) return c.json(docNotFound, 404);
    return c.json(meta.kind === "note" ? repo.documents.getNote(found.id, docId) : meta);
  });

  app.put("/api/applications/:id/documents/:docId", async (c) => {
    const found = findApp(c.req.param("id"));
    const docId = Number(c.req.param("docId"));
    if (!found || !repo.documents.get(found.id, docId)) return c.json(docNotFound, 404);
    const { content } = (await readJsonObject(c)) ?? {};
    if (typeof content !== "string")
      return c.json({ error: 'expected { "content": string }' }, 400);
    return c.json(repo.documents.updateNote(found.id, docId, content));
  });

  app.delete("/api/applications/:id/documents/:docId", (c) => {
    const found = findApp(c.req.param("id"));
    if (!found || !repo.documents.remove(found.id, Number(c.req.param("docId")))) {
      return c.json(docNotFound, 404);
    }
    return c.json({ removed: true });
  });

  // The document's bytes, for opening in a new tab or downloading.
  app.get("/api/applications/:id/documents/:docId/raw", (c) => {
    const found = findApp(c.req.param("id"));
    const doc = found && repo.documents.read(found.id, Number(c.req.param("docId")));
    if (!doc) return c.json(docNotFound, 404);
    return new Response(new Uint8Array(doc.body), {
      headers: rawDocumentHeaders(doc.meta.name, doc.meta.mime),
    });
  });
}

/** Types a browser renders natively and safely without script: PDFs, raster images, text, JSON. */
const INLINE_SAFE =
  /^(application\/pdf|image\/(png|jpeg|gif|webp)|text\/(plain|markdown)|application\/json)\b/;

/**
 * Headers for serving a stored document. This server is same-origin with the dashboard's API, so
 * a document must never run script: `nosniff` stops content sniffing, and anything not known to be
 * inert (SVG, HTML, unknown binaries) is sandboxed by CSP and sent as a download.
 */
export function rawDocumentHeaders(name: string, mime: string): Record<string, string> {
  const filename = name.split("/").pop() ?? "document";
  const inline = INLINE_SAFE.test(mime);
  const headers: Record<string, string> = {
    "content-type": mime,
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
    "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(filename)}`,
  };
  if (!inline) headers["content-security-policy"] = "sandbox; default-src 'none'";
  return headers;
}

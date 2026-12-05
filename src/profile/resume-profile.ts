import type { SkillProfile } from "@app/domain/types";
import { LLM_PROVIDERS } from "@app/matching/llm-providers";
import {
  resolveApiKey,
  resolveScorerModel,
  type SettingsReader,
  settingsWithEnvKey,
} from "@app/matching/resolve-settings";
import { RESUME_PARSER_SETTING } from "@app/matching/settings-keys";
import { buildProfile } from "./build-profile";
import { enrichProfileWithAi } from "./enrich-with-ai";
import { AnthropicResumeAiClient, type ResumeAiClient } from "./resume-ai";
import {
  type ResumeDictionaryRepo,
  resumeDictionary,
  withoutOffPackUnknowns,
} from "./resume-dictionary";

/** The repo subset a resume upload needs. */
export type ResumeProfileRepo = ResumeDictionaryRepo & {
  getLatestProfile(): SkillProfile | undefined;
};

/** Whether the user turned on Claude resume parsing (the Settings toggle). */
export function wantsAiResumeParsing(settings: SettingsReader): boolean {
  return settings.getSetting(RESUME_PARSER_SETTING)?.trim() === "ai";
}

/**
 * The Claude client for resume parsing, or undefined when the toggle is off or no API key is set
 * (the keyword parser is used then). Anthropic-only, like title triage.
 */
export function resumeAiClientFor(settings: SettingsReader): ResumeAiClient | undefined {
  const withEnv = settingsWithEnvKey(settings);
  if (!wantsAiResumeParsing(withEnv)) return undefined;
  const provider = LLM_PROVIDERS.anthropic;
  const apiKey = resolveApiKey(withEnv, provider);
  if (!apiKey) return undefined;
  return new AnthropicResumeAiClient({ apiKey, model: resolveScorerModel(withEnv, provider) });
}

/**
 * Build a profile from resume text: the keyword parser always runs, then Claude adds to it when a
 * client is given. Role keywords and categories aren't in the resume, so they carry over from the
 * current profile.
 */
export async function profileFromResume(
  repo: ResumeProfileRepo,
  resumeText: string,
  opts: { aiClient?: ResumeAiClient; onWarning?: (message: string) => void } = {},
): Promise<SkillProfile> {
  const { dictionary, aliases, isKnown, suggestPacks } = resumeDictionary(repo);
  const current = repo.getLatestProfile();
  const built = buildProfile({
    resumeText,
    dictionary,
    aliases,
    roleKeywords: current?.roleKeywords,
    categories: current?.categories,
    credentials: current?.credentials,
  });
  const suggestions = suggestPacks(resumeText);
  const profile = withoutOffPackUnknowns(
    suggestions.length > 0 ? { ...built, fieldPackSuggestions: suggestions } : built,
    isKnown,
  );
  if (!opts.aiClient) return profile;
  const enriched = await enrichProfileWithAi(profile, resumeText, {
    client: opts.aiClient,
    dictionary: dictionary ?? [],
    aliases,
    ...(opts.onWarning ? { onWarning: opts.onWarning } : {}),
  });
  return withoutOffPackUnknowns(enriched, isKnown);
}

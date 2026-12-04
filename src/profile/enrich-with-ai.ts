import { extractSkills, type SkillAliases } from "@app/domain/extract-skills";
import { normalizeSkill } from "@app/domain/normalize";
import { titleHasKeyword } from "@app/domain/title-keywords";
import type { SkillProfile, UnknownSkill } from "@app/domain/types";
import { errorMessage } from "@app/net/error-message";
import type { ResumeAiClient } from "./resume-ai";
import { MAX_ROLE_KEYWORD_SUGGESTIONS } from "./suggest-role-keywords";

export type EnrichDeps = {
  client: ResumeAiClient;
  dictionary: string[];
  aliases?: SkillAliases;
  onWarning?: (message: string) => void;
};

/** Lower-case, markdown markers dropped, dashes unified, whitespace collapsed: for quote checks. */
function flatten(text: string): string {
  return text
    .toLowerCase()
    .replace(/[*_`#>]/g, " ")
    .replace(/[‐-―]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Whether Claude's claimed skill is backed by the resume: the quoted evidence must appear in the
 * resume, and the evidence must mention the skill (a word of its name, or a dictionary alias).
 * This is the guard against invented skills.
 */
function isSupported(
  resume: string,
  name: string,
  evidence: string,
  dictionary: string[],
  aliases: SkillAliases | undefined,
): boolean {
  const quote = flatten(evidence);
  if (quote.length < 2 || !resume.includes(quote)) return false;
  const words = flatten(name)
    .split(/[\s/]+/)
    .filter((w) => w.length >= 2);
  if (words.some((w) => quote.includes(w))) return true;
  return extractSkills(quote, dictionary, aliases).includes(normalizeSkill(name));
}

/**
 * Add Claude's reading of the resume to a keyword-parsed profile. Skills Claude finds that the
 * dictionary knows join `skills`; ones it doesn't become add-to-dictionary candidates (with
 * Claude's category). Title keywords join the suggestions only if they appear in the resume.
 * Every claim is checked against the resume text. On any failure the keyword profile is returned
 * unchanged, marked `ai-fallback`, with a warning.
 */
export async function enrichProfileWithAi(
  profile: SkillProfile,
  resumeText: string,
  deps: EnrichDeps,
): Promise<SkillProfile> {
  let payload: Awaited<ReturnType<ResumeAiClient["parse"]>>;
  try {
    payload = await deps.client.parse(resumeText);
  } catch (error) {
    deps.onWarning?.(`Claude resume parsing failed: ${errorMessage(error)}; used keywords`);
    return { ...profile, parsedWith: "ai-fallback" };
  }

  const resume = flatten(resumeText);
  const known = new Set(deps.dictionary.map(normalizeSkill));
  const skills = new Set(profile.skills);
  const unknown = new Map<string, UnknownSkill>(
    (profile.unknownSkills ?? []).map((u) => [u.name, u]),
  );
  let rejected = 0;

  for (const claim of payload.skills) {
    if (!isSupported(resume, claim.name, claim.evidence, deps.dictionary, deps.aliases)) {
      rejected += 1;
      continue;
    }
    const name = normalizeSkill(claim.name);
    const canonical = deps.aliases?.get(name) ?? name;
    if (known.has(canonical)) {
      skills.add(canonical);
      unknown.delete(name);
    } else {
      unknown.set(name, { name, category: claim.category });
    }
  }
  if (rejected > 0) {
    deps.onWarning?.(`ignored ${rejected} skill(s) Claude listed that the resume doesn't show`);
  }

  const titleKeywords = payload.titleKeywords
    .map(normalizeSkill)
    .filter((k) => k && titleHasKeyword(resumeText, k));
  const suggested = [
    ...new Set([...titleKeywords, ...(profile.suggestedRoleKeywords ?? [])]),
  ].slice(0, MAX_ROLE_KEYWORD_SUGGESTIONS);

  return {
    ...profile,
    skills: [...skills],
    ...(suggested.length > 0 ? { suggestedRoleKeywords: suggested } : {}),
    ...(unknown.size > 0 ? { unknownSkills: [...unknown.values()] } : {}),
    parsedWith: "ai",
  };
}

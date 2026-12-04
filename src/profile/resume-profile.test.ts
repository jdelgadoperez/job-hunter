import { ANTHROPIC_KEY_SETTING, RESUME_PARSER_SETTING } from "@app/matching/settings-keys";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicResumeAiClient, FakeResumeAiClient } from "./resume-ai";
import {
  profileFromResume,
  type ResumeProfileRepo,
  resumeAiClientFor,
  wantsAiResumeParsing,
} from "./resume-profile";

function settings(values: Record<string, string>) {
  return { getSetting: (key: string) => values[key] };
}

function repo(overrides: Partial<ResumeProfileRepo> = {}): ResumeProfileRepo {
  return {
    getSkillDictionary: () => ["typescript", "kubernetes"],
    getSkillAliasMap: () => new Map([["k8s", "kubernetes"]]),
    getLatestProfile: () => ({ skills: [], roleKeywords: ["backend"], categories: ["remote"] }),
    ...overrides,
  };
}

describe("wantsAiResumeParsing / resumeAiClientFor", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is off unless the setting is 'ai'", () => {
    expect(wantsAiResumeParsing(settings({}))).toBe(false);
    expect(wantsAiResumeParsing(settings({ [RESUME_PARSER_SETTING]: "keywords" }))).toBe(false);
    expect(wantsAiResumeParsing(settings({ [RESUME_PARSER_SETTING]: " ai " }))).toBe(true);
  });

  it("returns a client only when the toggle is on and a key is set", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    expect(resumeAiClientFor(settings({ [ANTHROPIC_KEY_SETTING]: "sk-1" }))).toBeUndefined();
    expect(resumeAiClientFor(settings({ [RESUME_PARSER_SETTING]: "ai" }))).toBeUndefined();
    expect(
      resumeAiClientFor(
        settings({ [RESUME_PARSER_SETTING]: "ai", [ANTHROPIC_KEY_SETTING]: "sk-1" }),
      ),
    ).toBeInstanceOf(AnthropicResumeAiClient);
  });

  it("falls back to the ANTHROPIC_API_KEY env var", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-env");
    expect(resumeAiClientFor(settings({ [RESUME_PARSER_SETTING]: "ai" }))).toBeInstanceOf(
      AnthropicResumeAiClient,
    );
  });
});

describe("profileFromResume", () => {
  it("parses with keywords and aliases, keeping role keywords and categories", async () => {
    const profile = await profileFromResume(repo(), "TypeScript on k8s");
    expect(profile.skills).toEqual(["typescript", "kubernetes"]);
    expect(profile.roleKeywords).toEqual(["backend"]);
    expect(profile.categories).toEqual(["remote"]);
    expect(profile.parsedWith).toBe("keywords");
  });

  it("uses the default dictionary when the stored one is empty", async () => {
    const profile = await profileFromResume(
      repo({ getSkillDictionary: () => [], getLatestProfile: () => undefined }),
      "TypeScript",
    );
    expect(profile.skills).toContain("typescript");
    expect(profile.roleKeywords).toEqual([]);
  });

  it("adds Claude's pass when a client is given", async () => {
    const warnings: string[] = [];
    const profile = await profileFromResume(repo(), "TypeScript and NestJS", {
      aiClient: new FakeResumeAiClient({
        skills: [{ name: "NestJS", category: "engineering", evidence: "NestJS" }],
        titleKeywords: [],
      }),
      onWarning: (m) => warnings.push(m),
    });
    expect(profile.parsedWith).toBe("ai");
    expect(profile.unknownSkills).toEqual([{ name: "nestjs", category: "engineering" }]);
    expect(warnings).toEqual([]);
  });

  it("works without a warning sink", async () => {
    const profile = await profileFromResume(repo(), "TypeScript", {
      aiClient: new FakeResumeAiClient(new Error("down")),
    });
    expect(profile.parsedWith).toBe("ai-fallback");
  });
});

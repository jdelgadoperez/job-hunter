import skillAdditions from "@app/domain/data/skill-additions.json";
import skillSeed from "@app/domain/data/skill-seed.json";
import { Repository } from "@app/storage/repository";
import { describe, expect, it } from "vitest";
import {
  applyConfig,
  prepareSkillDictionary,
  SKILL_ADDITIONS_VERSION_SETTING,
  type SkillAdditions,
  seedSkillDictionary,
  topUpSkillDictionary,
} from "./setup-config";

function newRepo(): Repository {
  return new Repository(":memory:");
}

describe("seedSkillDictionary", () => {
  it("seeds skills and returns the dictionary size", () => {
    const repo = newRepo();
    const count = seedSkillDictionary(repo, [
      { name: "typescript", category: "engineering" },
      { name: "react", category: "engineering" },
    ]);
    expect(count).toBe(2);
    expect(repo.getSkillDictionary()).toContain("typescript");
    repo.close();
  });
});

describe("applyConfig", () => {
  it("persists the key and builds a profile when both are given", () => {
    const repo = newRepo();
    seedSkillDictionary(repo, [{ name: "typescript", category: "engineering" }]);
    const result = applyConfig(repo, {
      apiKey: "  sk-123  ",
      resumeText: "I have built systems with TypeScript.",
    });

    expect(result.savedApiKey).toBe(true);
    expect(result.profileSkills).not.toBeNull();
    expect(repo.getSetting("anthropicApiKey")).toBe("sk-123");
    expect(repo.getLatestProfile()?.skills).toContain("typescript");
    repo.close();
  });

  it("keeps the role keywords already on the profile when re-run with a resume", () => {
    const repo = newRepo();
    repo.saveProfile({ skills: [], roleKeywords: ["platform"], categories: [] });
    applyConfig(repo, { resumeText: "TypeScript" });
    expect(repo.getLatestProfile()?.roleKeywords).toEqual(["platform"]);
    repo.close();
  });

  it("skips key and profile when omitted", () => {
    const repo = newRepo();
    const result = applyConfig(repo, {});
    expect(result.savedApiKey).toBe(false);
    expect(result.profileSkills).toBeNull();
    expect(repo.getSetting("anthropicApiKey")).toBeUndefined();
    expect(repo.getLatestProfile()).toBeUndefined();
    repo.close();
  });
});

describe("topUpSkillDictionary", () => {
  const additions: SkillAdditions = {
    version: 3,
    skills: [
      { name: "nestjs", category: "engineering", since: 2 },
      { name: "drizzle", category: "engineering", since: 3 },
    ],
    aliases: [
      { alias: "nest", skill: "nestjs", since: 2 },
      { alias: "k8s", skill: "kubernetes", since: 3 },
    ],
  };

  function seeded(): Repository {
    const repo = newRepo();
    seedSkillDictionary(repo, [{ name: "kubernetes", category: "engineering" }]);
    return repo;
  }

  it("does nothing on an unseeded dictionary", () => {
    const repo = newRepo();
    expect(topUpSkillDictionary(repo, additions)).toBe(0);
    expect(repo.getSkillDictionary()).toEqual([]);
    repo.close();
  });

  it("adds everything newer than version 1 and records the version", () => {
    const repo = seeded();
    expect(topUpSkillDictionary(repo, additions)).toBe(4);
    expect(repo.getSkillDictionary()).toEqual(
      expect.arrayContaining(["kubernetes", "nestjs", "drizzle"]),
    );
    expect(repo.getSkillAliasMap().get("k8s")).toBe("kubernetes");
    expect(repo.getSetting(SKILL_ADDITIONS_VERSION_SETTING)).toBe("3");
    // Already current: a second run is a no-op, and a deleted skill stays deleted.
    repo.removeSkill("nestjs");
    expect(topUpSkillDictionary(repo, additions)).toBe(0);
    expect(repo.getSkillDictionary()).not.toContain("nestjs");
    repo.close();
  });

  it("adds only the entries newer than the stored version", () => {
    const repo = seeded();
    repo.setSetting(SKILL_ADDITIONS_VERSION_SETTING, "2");
    expect(topUpSkillDictionary(repo, additions)).toBe(2);
    expect(repo.getSkillDictionary()).not.toContain("nestjs");
    expect(repo.getSkillDictionary()).toContain("drizzle");
    repo.close();
  });

  it("ships a well-formed additions file", () => {
    expect(skillAdditions.version).toBeGreaterThanOrEqual(2);
    for (const s of skillAdditions.skills)
      expect(s.since).toBeLessThanOrEqual(skillAdditions.version);
    const names = new Set(skillAdditions.skills.map((s) => s.name));
    expect(names.size).toBe(skillAdditions.skills.length);
  });

  it("lands every shipped alias on a real seeded install", () => {
    const repo = newRepo();
    seedSkillDictionary(repo, skillSeed.skills);
    topUpSkillDictionary(repo);
    expect(repo.listSkillAliases()).toHaveLength(skillAdditions.aliases.length);
    repo.close();
  });
});

describe("prepareSkillDictionary", () => {
  const additions: SkillAdditions = {
    version: 2,
    skills: [{ name: "nestjs", category: "engineering", since: 2 }],
    aliases: [],
  };

  it("seeds an empty dictionary, then applies the curated additions", () => {
    const repo = newRepo();
    const seeded = prepareSkillDictionary(
      repo,
      [{ name: "kubernetes", category: "engineering" }],
      additions,
    );
    expect(seeded).toBe(1);
    expect(repo.getSkillDictionary()).toEqual(["kubernetes", "nestjs"]);
    repo.close();
  });

  it("leaves a seeded dictionary and the user's edits alone", () => {
    const repo = newRepo();
    seedSkillDictionary(repo, [{ name: "terraform", category: "engineering" }]);
    expect(
      prepareSkillDictionary(repo, [{ name: "kubernetes", category: "engineering" }], additions),
    ).toBe(0);
    expect(repo.getSkillDictionary()).not.toContain("kubernetes");
    repo.close();
  });

  it("seeds the bundled dictionary by default", () => {
    const repo = newRepo();
    expect(prepareSkillDictionary(repo)).toBe(skillSeed.skills.length);
    expect(prepareSkillDictionary(repo)).toBe(0);
    repo.close();
  });
});

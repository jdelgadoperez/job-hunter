import skillSeed from "@app/domain/data/skill-seed.json";
import { describe, expect, it } from "vitest";
import { Repository } from "./repository";

function newRepo(): Repository {
  return new Repository(":memory:");
}

describe("Repository skills dictionary", () => {
  it("returns an empty dictionary before seeding", () => {
    const repo = newRepo();
    expect(repo.getSkillDictionary()).toEqual([]);
    repo.close();
  });

  it("round-trips the seeded skill names", () => {
    const repo = newRepo();
    repo.seedSkills(skillSeed.skills);
    const dictionary = repo.getSkillDictionary();
    expect(dictionary).toContain("adobe photoshop");
    expect(dictionary).toContain("seo");
    expect(dictionary).toHaveLength(skillSeed.skills.length);
    repo.close();
  });

  it("is idempotent across re-seeding", () => {
    const repo = newRepo();
    repo.seedSkills(skillSeed.skills);
    repo.seedSkills(skillSeed.skills);
    expect(repo.getSkillDictionary()).toHaveLength(skillSeed.skills.length);
    repo.close();
  });

  it("normalizes skill names added directly so casing variants don't duplicate", () => {
    const repo = newRepo();
    repo.addSkill("TypeScript", "engineering");
    // Same skill, different casing — must update the existing row, not add one.
    repo.addSkill("typescript", "language");

    expect(repo.listSkills()).toEqual([{ name: "typescript", category: "language" }]);

    // Removal must match on the same normalized key regardless of the casing used to add it.
    expect(repo.removeSkill("TYPESCRIPT")).toBe(true);
    expect(repo.listSkills()).toEqual([]);
    repo.close();
  });

  it("normalizes seeded skill names so casing variants don't duplicate", () => {
    const repo = newRepo();
    repo.seedSkills([
      { name: "TypeScript", category: "engineering" },
      { name: "typescript", category: "engineering" },
    ]);
    expect(repo.getSkillDictionary()).toEqual(["typescript"]);
    repo.close();
  });
});

describe("Repository skill aliases", () => {
  function seeded(): Repository {
    const repo = newRepo();
    repo.seedSkills([
      { name: "kubernetes", category: "engineering" },
      { name: "tailwind css", category: "engineering" },
    ]);
    return repo;
  }

  it("adds, lists, maps and removes aliases (normalized)", () => {
    const repo = seeded();
    repo.addSkillAlias(" K8s ", "Kubernetes");
    repo.addSkillAlias("tailwind", "tailwind css");
    expect(repo.listSkillAliases()).toEqual([
      { alias: "k8s", skill: "kubernetes" },
      { alias: "tailwind", skill: "tailwind css" },
    ]);
    expect(repo.getSkillAliasMap().get("k8s")).toBe("kubernetes");
    expect(repo.removeSkillAlias("K8S")).toBe(true);
    expect(repo.removeSkillAlias("k8s")).toBe(false);
    repo.close();
  });

  it("re-points an existing alias", () => {
    const repo = seeded();
    repo.addSkillAlias("k8s", "kubernetes");
    repo.addSkillAlias("k8s", "tailwind css");
    expect(repo.listSkillAliases()).toEqual([{ alias: "k8s", skill: "tailwind css" }]);
    repo.close();
  });

  it("rejects aliases that are missing, shadow a skill, or point nowhere", () => {
    const repo = seeded();
    expect(() => repo.addSkillAlias("kubernetes", "kubernetes")).toThrow(/must differ/);
    expect(() => repo.addSkillAlias(" ", "kubernetes")).toThrow(/must differ/);
    expect(() => repo.addSkillAlias("k8s", "nomad")).toThrow(/not in the skill dictionary/);
    expect(() => repo.addSkillAlias("tailwind css", "kubernetes")).toThrow(/already a dictionary/);
    repo.close();
  });

  it("removing a skill removes its aliases; adding a skill drops a same-named alias", () => {
    const repo = seeded();
    repo.addSkillAlias("k8s", "kubernetes");
    repo.addSkillAlias("tailwind", "tailwind css");
    repo.removeSkill("kubernetes");
    expect(repo.listSkillAliases()).toEqual([{ alias: "tailwind", skill: "tailwind css" }]);
    repo.addSkill("Tailwind", "engineering");
    expect(repo.listSkillAliases()).toEqual([]);
    expect(repo.getSkillDictionary()).toContain("tailwind");
    repo.close();
  });

  it("insertMissingSkills adds only what's missing and keeps user edits", () => {
    const repo = seeded();
    repo.addSkill("kubernetes", "operations");
    repo.addSkillAlias("k8s", "kubernetes");
    repo.insertMissingSkills(
      [
        { name: "Kubernetes", category: "engineering" },
        { name: "NestJS", category: "engineering" },
      ],
      [
        { alias: "k8s", skill: "tailwind css" },
        { alias: "nest", skill: "nestjs" },
        // Skipped: the target isn't a skill, or the alias already is one.
        { alias: "gql", skill: "graphql" },
        { alias: "kubernetes", skill: "nestjs" },
      ],
    );
    expect(repo.listSkills()).toContainEqual({ name: "kubernetes", category: "operations" });
    expect(repo.getSkillDictionary()).toContain("nestjs");
    expect(repo.listSkillAliases()).toEqual([
      { alias: "k8s", skill: "kubernetes" },
      { alias: "nest", skill: "nestjs" },
    ]);
    repo.close();
  });
});

import type { JobPosting } from "@app/domain/types";
import { profileFromResume } from "@app/profile/resume-profile";
import { Repository } from "@app/storage/repository";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fieldPackStatuses,
  profileForPrompts,
  setFieldPackMode,
  UnknownFieldPackError,
} from "./field-pack-settings";
import { HeuristicScorer } from "./heuristic-scorer";
import { FIELD_PACKS_SETTING } from "./settings-keys";

let repo: Repository;

beforeEach(() => {
  repo = new Repository(":memory:");
  repo.seedSkills([
    { name: "typescript", category: "engineering" },
    { name: "kubernetes", category: "engineering" },
    { name: "roadmapping", category: "product" },
    { name: "prd", category: "product" },
    { name: "venipuncture", category: "veterinary" },
    { name: "fluid therapy", category: "veterinary" },
  ]);
});

afterEach(() => repo.close());

const status = (id: string) => fieldPackStatuses(repo).find((s) => s.id === id);

const posting = (id: string): JobPosting => ({
  id,
  company: "acme",
  title: "Role",
  url: `https://example.test/${id}`,
  source: "test",
  description: "desc",
  fetchedAt: new Date("2026-06-26T00:00:00Z"),
});

describe("field pack settings", () => {
  it("reports every pack as auto until the user sets one", () => {
    repo.saveProfile({ skills: ["typescript", "kubernetes"], roleKeywords: [], categories: [] });
    expect(status("engineering")).toMatchObject({ mode: "auto", reason: "inferred" });
    expect(status("veterinary")).toMatchObject({ mode: "auto", reason: "off", skillCount: 2 });
  });

  it("stores a mode, returns the new statuses, and rejects unknown packs", () => {
    const statuses = setFieldPackMode(repo, "product", "exclude");
    expect(statuses.find((s) => s.id === "product")).toMatchObject({ reason: "excluded" });
    expect(repo.getSetting(FIELD_PACKS_SETTING)).toBe('{"product":"exclude"}');

    setFieldPackMode(repo, "product", "auto");
    expect(repo.getSetting(FIELD_PACKS_SETTING)).toBe("{}");

    expect(() => setFieldPackMode(repo, "nope", "include")).toThrow(UnknownFieldPackError);
  });

  it("forgets triage rejections but keeps Claude scores", () => {
    repo.saveProfile({ skills: ["typescript"], roleKeywords: [], categories: [] });
    for (const id of ["dropped", "llm"]) repo.savePosting(posting(id));
    const result = { score: 40, matchedSkills: [], missingSkills: [] };
    repo.saveMatchResult("dropped", result, "triage-dropped");
    repo.saveMatchResult("llm", { ...result, score: 90 }, "llm");

    setFieldPackMode(repo, "product", "exclude");
    const tags = new Map(
      repo.listPostingsForScoring({ minHeuristic: 0 }).map((c) => [c.posting.id, c.scorer]),
    );
    expect(tags.get("dropped")).toBe("heuristic");
    expect(tags.get("llm")).toBe("llm");
  });

  it("suggests an off pack on resume upload and adds its skills when it's turned on", async () => {
    repo.saveProfile(
      await profileFromResume(repo, "Venipuncture and fluid therapy. Some TypeScript."),
    );
    const before = repo.getLatestProfile();
    expect(before?.skills).toEqual(["typescript"]);
    expect(before?.fieldPackSuggestions).toEqual([
      { pack: "veterinary", skills: ["fluid therapy", "venipuncture"] },
    ]);

    setFieldPackMode(repo, "veterinary", "include");
    const after = repo.getLatestProfile();
    expect(after?.skills).toEqual(["typescript", "fluid therapy", "venipuncture"]);
    expect(after?.fieldPackSuggestions).toBeUndefined();
    expect(status("veterinary")).toMatchObject({ reason: "included", profileSkillCount: 2 });

    // Now the parser recognizes the pack directly.
    const reparsed = await profileFromResume(repo, "Venipuncture and fluid therapy.");
    expect(reparsed.skills).toEqual(["fluid therapy", "venipuncture"]);
    expect(reparsed.fieldPackSuggestions).toBeUndefined();
  });

  it("keeps an excluded pack out of resume parsing and the scorer", async () => {
    setFieldPackMode(repo, "product", "exclude");
    const profile = await profileFromResume(repo, "Roadmapping, PRD, TypeScript, Kubernetes");
    expect(profile.skills).toEqual(["kubernetes", "typescript"]);
    const result = HeuristicScorer.fromCatalog(repo).score(
      { ...profile, skills: [...profile.skills, "prd", "roadmapping"] },
      { ...posting("p"), description: "PRD and roadmapping" },
    );
    expect(result.matchedSkills).toEqual([]);
  });

  it("recognizes nothing (not the built-in list) when every pack with skills is off", async () => {
    for (const id of ["engineering", "product"]) setFieldPackMode(repo, id, "exclude");
    const profile = await profileFromResume(repo, "TypeScript, Kubernetes, PRD");
    expect(profile.skills).toEqual([]);
  });

  it("doesn't offer off-pack skills as unknown dictionary additions", async () => {
    const profile = await profileFromResume(
      repo,
      "## Skills\nVenipuncture, fluid therapy, basket weaving",
    );
    expect(profile.unknownSkills?.map((u) => u.name)).toEqual(["basket weaving"]);
  });

  it("drops off-pack skills Claude reports as unknown", async () => {
    const profile = await profileFromResume(repo, "Venipuncture. TypeScript.", {
      aiClient: {
        parse: async () => ({
          skills: [
            { name: "venipuncture", category: "healthcare", evidence: "Venipuncture" },
            { name: "TypeScript", category: "engineering", evidence: "TypeScript" },
          ],
          titleKeywords: [],
        }),
      },
    });
    expect(profile.skills).toContain("typescript");
    expect(profile.unknownSkills).toBeUndefined();
  });

  it("gives the prompts the user's areas and excluded fields", () => {
    const profile = { skills: ["typescript", "kubernetes"], roleKeywords: [], categories: [] };
    expect(profileForPrompts(repo, profile)).toEqual({
      ...profile,
      categories: ["Software engineering"],
    });
    setFieldPackMode(repo, "product", "exclude");
    expect(profileForPrompts(repo, profile)).toMatchObject({
      categories: ["Software engineering"],
      excludedFields: ["Product management"],
    });
  });

  it("keeps the user's own categories ahead of the area labels", () => {
    const profile = {
      skills: ["typescript", "kubernetes"],
      roleKeywords: [],
      categories: ["devops"],
    };
    expect(profileForPrompts(repo, profile).categories).toEqual(["devops", "Software engineering"]);
  });

  it("leaves the profile alone without a dictionary", () => {
    const empty = new Repository(":memory:");
    const profile = { skills: ["go"], roleKeywords: [], categories: ["x"] };
    expect(profileForPrompts(empty, profile)).toBe(profile);
    empty.close();
  });
});

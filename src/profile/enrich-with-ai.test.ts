import type { SkillProfile } from "@app/domain/types";
import { describe, expect, it } from "vitest";
import { enrichProfileWithAi } from "./enrich-with-ai";
import { FakeResumeAiClient, type ResumeAiPayload } from "./resume-ai";

const RESUME = [
  "Senior Software Engineer, Platform",
  "- Built **event-driven** services in NestJS and TypeScript",
  "- Ran workloads on k8s",
  "Skills: Sequelize",
].join("\n");

const base: SkillProfile = {
  skills: ["typescript"],
  roleKeywords: [],
  categories: [],
  suggestedRoleKeywords: ["senior", "software engineer"],
  unknownSkills: [{ name: "sequelize" }],
  parsedWith: "keywords",
};

const DICTIONARY = ["typescript", "kubernetes", "sequelize"];

function enrich(payload: ResumeAiPayload | Error, warnings: string[] = []) {
  return enrichProfileWithAi(base, RESUME, {
    client: new FakeResumeAiClient(payload),
    dictionary: DICTIONARY,
    aliases: new Map([["k8s", "kubernetes"]]),
    onWarning: (m) => warnings.push(m),
  });
}

describe("enrichProfileWithAi", () => {
  it("adds supported skills: known ones to skills, new ones as dictionary candidates", async () => {
    const profile = await enrich({
      skills: [
        { name: "NestJS", category: "engineering", evidence: "services in NestJS" },
        {
          name: "Event-driven architecture",
          category: "engineering",
          evidence: "Built event-driven services",
        },
        // Known through an alias: the evidence names the alias, not the skill.
        { name: "Kubernetes", category: "engineering", evidence: "workloads on k8s" },
        // Now in the dictionary, so it leaves the unknown list.
        { name: "Sequelize", category: "engineering", evidence: "Sequelize" },
      ],
      titleKeywords: ["platform"],
    });
    expect(profile.parsedWith).toBe("ai");
    expect(profile.skills).toEqual(["typescript", "kubernetes", "sequelize"]);
    expect(profile.unknownSkills).toEqual([
      { name: "nestjs", category: "engineering" },
      { name: "event-driven architecture", category: "engineering" },
    ]);
    expect(profile.suggestedRoleKeywords).toEqual(["platform", "senior", "software engineer"]);
  });

  it("drops claims the resume doesn't back up, with a warning", async () => {
    const warnings: string[] = [];
    const profile = await enrich(
      {
        skills: [
          // The quote isn't in the resume.
          { name: "Go", category: "engineering", evidence: "wrote Go services" },
          // The quote is real but doesn't mention the skill.
          { name: "Rust", category: "engineering", evidence: "Ran workloads" },
          { name: "Java", category: "engineering", evidence: "" },
        ],
        // Title keywords must appear in the resume too.
        titleKeywords: ["machine learning"],
      },
      warnings,
    );
    expect(profile.skills).toEqual(["typescript"]);
    expect(profile.unknownSkills).toEqual([{ name: "sequelize" }]);
    expect(profile.suggestedRoleKeywords).toEqual(["senior", "software engineer"]);
    expect(warnings).toEqual(["ignored 3 skill(s) Claude listed that the resume doesn't show"]);
  });

  it("falls back to the keyword profile when the call fails", async () => {
    const warnings: string[] = [];
    const profile = await enrich(new Error("rate limited"), warnings);
    expect(profile).toEqual({ ...base, parsedWith: "ai-fallback" });
    expect(warnings).toEqual(["Claude resume parsing failed: rate limited; used keywords"]);
  });

  it("omits empty suggestion and unknown lists", async () => {
    const profile = await enrichProfileWithAi(
      { skills: [], roleKeywords: [], categories: [] },
      "nothing here",
      { client: new FakeResumeAiClient({ skills: [], titleKeywords: [] }), dictionary: [] },
    );
    expect(profile).toEqual({ skills: [], roleKeywords: [], categories: [], parsedWith: "ai" });
  });
});

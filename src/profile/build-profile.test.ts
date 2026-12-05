import { extractSkills } from "@app/domain/extract-skills";
import { normalizeSkill } from "@app/domain/normalize";
import { describe, expect, it } from "vitest";
import { buildProfile } from "./build-profile";

describe("buildProfile", () => {
  it("suggests credentials from the resume, skipping ones the user already confirmed", () => {
    const resumeText = "Registered Nurse (RN), Texas\nCertified Public Accountant, Ohio";
    expect(buildProfile({ resumeText }).suggestedCredentials).toEqual([
      { name: "RN", jurisdictions: ["Texas"] },
      { name: "CPA", jurisdictions: ["Ohio"] },
    ]);
    const held = [{ name: "RN", jurisdictions: ["Texas"] }];
    const profile = buildProfile({ resumeText, credentials: held });
    expect(profile.credentials).toEqual(held);
    expect(profile.suggestedCredentials).toEqual([{ name: "CPA", jurisdictions: ["Ohio"] }]);
    expect(buildProfile({ resumeText: "TypeScript" }).suggestedCredentials).toBeUndefined();
  });

  it("merges resume-extracted skills with manual skills, normalized and deduped", () => {
    const resumeText = "Engineer with TypeScript and React.";
    const profile = buildProfile({
      resumeText,
      manualSkills: ["AWS", "typescript"],
    });

    const fromResume = extractSkills(resumeText);
    for (const skill of fromResume) {
      expect(profile.skills).toContain(skill);
    }
    expect(profile.skills).toContain(normalizeSkill("AWS"));

    const tsCount = profile.skills.filter((s) => s === normalizeSkill("TypeScript")).length;
    expect(tsCount).toBe(1);
  });

  it("suggests role keywords from resume title lines without applying them", () => {
    const profile = buildProfile({ resumeText: "Staff Backend Engineer\nTypeScript" });
    expect(profile.suggestedRoleKeywords).toEqual(["staff", "backend"]);
    expect(profile.roleKeywords).toEqual([]);
  });

  it("omits suggestions when the resume has no title lines", () => {
    expect(buildProfile({ resumeText: "TypeScript" })).not.toHaveProperty("suggestedRoleKeywords");
  });

  it("passes through role keywords and categories", () => {
    const profile = buildProfile({
      roleKeywords: ["Frontend Engineer"],
      categories: ["Engineering", "Remote"],
      yearsExperience: 15,
    });
    expect(profile.roleKeywords).toContain("frontend engineer");
    expect(profile.categories).toEqual(["Engineering", "Remote"]);
    expect(profile.yearsExperience).toBe(15);
  });

  it("produces an empty skill list when given no input", () => {
    const profile = buildProfile({});
    expect(profile.skills).toEqual([]);
  });

  it("marks a resume-built profile as keyword-parsed", () => {
    expect(buildProfile({ resumeText: "TypeScript" }).parsedWith).toBe("keywords");
    expect(buildProfile({})).not.toHaveProperty("parsedWith");
  });

  it("lists skills-section items the dictionary doesn't know", () => {
    const profile = buildProfile({
      resumeText: "Skills: TypeScript, NestJS, REST APIs, k8s, Sequelize",
      dictionary: ["typescript", "rest", "kubernetes"],
      aliases: new Map([["k8s", "kubernetes"]]),
    });
    expect(profile.skills).toEqual(["typescript", "rest", "kubernetes"]);
    expect(profile.unknownSkills).toEqual([{ name: "nestjs" }, { name: "sequelize" }]);
  });

  it("omits unknown skills when every listed item is known", () => {
    const profile = buildProfile({ resumeText: "Skills: TypeScript", dictionary: ["typescript"] });
    expect(profile).not.toHaveProperty("unknownSkills");
  });
});

import { describe, expect, it } from "vitest";
import { harvestSkillListItems, MAX_SKILL_LIST_ITEMS } from "./skills-section";

describe("harvestSkillListItems", () => {
  it("reads labelled list lines", () => {
    const resume = [
      "Jess Example",
      "Senior Software Engineer",
      "Languages: TypeScript, Python; Go",
      "**Frameworks:** NestJS | Redux • Sequelize",
    ].join("\n");
    expect(harvestSkillListItems(resume)).toEqual([
      "TypeScript",
      "Python",
      "Go",
      "NestJS",
      "Redux",
      "Sequelize",
    ]);
  });

  it("reads list lines under a Skills heading until the next heading", () => {
    const resume = [
      "## Skills",
      "- Backend — Node.js, Temporal (workflows), event-driven architecture",
      "- AWS / Terraform and GitHub Actions",
      "- Kubernetes",
      "- Led the migration of every service to a new deploy pipeline",
      "## Experience",
      "Built things with Kafka, Redis, and love.",
    ].join("\n");
    expect(harvestSkillListItems(resume)).toEqual([
      "Node.js",
      "Temporal",
      "workflows",
      "event-driven architecture",
      "AWS",
      "Terraform",
      "GitHub Actions",
      "Kubernetes",
    ]);
  });

  it("treats a short plain line as a heading", () => {
    const resume = ["Technical Skills", "Docker, Kubernetes", "Work History", "Acme, Inc"].join(
      "\n",
    );
    expect(harvestSkillListItems(resume)).toEqual(["Docker", "Kubernetes"]);
  });

  it("ignores labels that aren't skills lists, long phrases and non-words", () => {
    const resume = [
      "Location: Pensacola, FL",
      "Skills: Building reliable distributed systems at very large scale, 42, C, SQL",
    ].join("\n");
    expect(harvestSkillListItems(resume)).toEqual(["SQL"]);
  });

  it("de-duplicates case-insensitively and caps the harvest", () => {
    expect(harvestSkillListItems("Skills: React, react, REACT")).toEqual(["React"]);
    const many = Array.from({ length: 120 }, (_, i) => `tool${i}`).join(", ");
    expect(harvestSkillListItems(`Tools: ${many}`)).toHaveLength(MAX_SKILL_LIST_ITEMS);
  });
});

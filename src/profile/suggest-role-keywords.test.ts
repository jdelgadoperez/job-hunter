import { titleHasKeyword } from "@app/domain/title-keywords";
import { describe, expect, it } from "vitest";
import { MAX_ROLE_KEYWORD_SUGGESTIONS, suggestRoleKeywords } from "./suggest-role-keywords";

const resume = `# Alex Example
Senior Software Engineer, Platform Engineering — Acme (2022–present)
Led a migration of our workflow platform to a new orchestration layer, cutting failures in half and
mentoring four engineers along the way across several teams.
### Senior Full-Stack Engineer | Beta Co | 2019–2022
Software Engineer, Back-end · Gamma Inc
Skills: TypeScript, Node.js, AWS`;

describe("suggestRoleKeywords", () => {
  it("picks seniority and focus words from title lines, most frequent first", () => {
    expect(suggestRoleKeywords(resume)).toEqual([
      "senior",
      "software engineer",
      "platform",
      "full stack",
      "backend",
    ]);
  });

  it("ignores long sentences that merely mention engineers", () => {
    const text =
      "I partnered with the data platform and security engineers to ship a staff-wide onboarding program for every new hire";
    expect(suggestRoleKeywords(text)).toEqual([]);
  });

  it("skips bullet points that mention engineering", () => {
    const text = `Senior Software Engineer
- Built data platform used by the engineering org
- Led cloud migration for engineering
* Mentored the data engineering team
1. Ran the platform engineering guild`;
    expect(suggestRoleKeywords(text)).toEqual(["senior", "software engineer"]);
  });

  it("returns nothing for a resume with no title lines", () => {
    expect(suggestRoleKeywords("Skills: TypeScript\nEducation: BS")).toEqual([]);
  });

  it("caps the number of suggestions", () => {
    const many =
      "Senior Staff Principal Backend Frontend Platform Infrastructure DevOps Cloud Data Engineer";
    expect(suggestRoleKeywords(many)).toHaveLength(MAX_ROLE_KEYWORD_SUGGESTIONS);
  });

  it("reads titles from fields other than engineering", () => {
    const pm = `### Senior Product Manager, Growth — Acme (2021–present)
- Ran 30+ experiments with the growth engineering team
### Product Manager — Beta Fintech
Associate Product Manager | Gamma Health`;
    expect(suggestRoleKeywords(pm)).toEqual(["product manager", "senior", "growth", "associate"]);

    expect(suggestRoleKeywords("Senior UX Designer")).toEqual([
      "senior",
      "designer",
      "user experience",
    ]);
    expect(suggestRoleKeywords("Data Analyst, Marketing Analytics")).toEqual([
      "data",
      "analyst",
      "analytics",
      "marketing",
    ]);
    expect(suggestRoleKeywords("Account Executive, Enterprise Sales")).toEqual([
      "account executive",
      "sales",
    ]);
    expect(suggestRoleKeywords("Technical Recruiter")).toEqual(["recruiter"]);
    expect(suggestRoleKeywords("Customer Success Manager")).toEqual(["customer success"]);
  });

  it("reads titles that end in a common role noun", () => {
    expect(suggestRoleKeywords("Marketing Specialist — Acme")).toEqual(["marketing"]);
    expect(suggestRoleKeywords("Senior Sales Representative, Enterprise")).toEqual([
      "senior",
      "sales",
    ]);
    expect(suggestRoleKeywords("Growth Marketer")).toEqual(["growth"]);
    expect(suggestRoleKeywords("Head, Product Operations")).toEqual(["operations"]);
  });

  it("doesn't read summary sentences as titles", () => {
    expect(
      suggestRoleKeywords("Senior consultant driving revenue growth through sales operations"),
    ).toEqual([]);
  });

  it("suggests only keywords that match the titles they came from", () => {
    const titles = [
      "Director of Product Management",
      "Group Product Manager, Platform",
      "Head of Design",
      "VP, Marketing",
      "Recruiting Lead",
      "Project Manager",
    ];
    for (const title of titles) {
      for (const keyword of suggestRoleKeywords(title)) {
        expect(titleHasKeyword(title, keyword), `${keyword} in ${title}`).toBe(true);
      }
    }
  });
});

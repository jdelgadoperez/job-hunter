import type { JobPosting, SkillProfile } from "@app/domain/types";
import { describe, expect, it } from "vitest";
import {
  applyRemotePenalty,
  FULL_EVIDENCE_SKILLS,
  HeuristicScorer,
  REMOTE_PENALTY_FACTOR,
} from "./heuristic-scorer";

function posting(overrides: Partial<JobPosting>): JobPosting {
  return {
    id: "1",
    company: "Acme",
    title: "Engineer",
    url: "https://example.com/1",
    source: "test",
    description: "",
    fetchedAt: new Date(0),
    ...overrides,
  };
}

const profile: SkillProfile = {
  skills: ["typescript", "react"],
  roleKeywords: ["frontend engineer"],
  categories: [],
};

describe("HeuristicScorer", () => {
  const scorer = new HeuristicScorer();

  it("identifies matched and missing skills from the posting", () => {
    const result = scorer.score(
      profile,
      posting({ description: "We need TypeScript, React, and Go." }),
    );
    expect(result.matchedSkills.sort()).toEqual(["react", "typescript"]);
    expect(result.missingSkills).toContain("go");
  });

  it("keeps the score within 0..100", () => {
    const result = scorer.score(profile, posting({ description: "TypeScript React Go AWS" }));
    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.score).toBeLessThanOrEqual(100);
  });

  it("scores a fully-matching posting higher than a partially-matching one", () => {
    const full = scorer.score(profile, posting({ description: "TypeScript and React." }));
    const partial = scorer.score(profile, posting({ description: "TypeScript, React, Go, AWS." }));
    expect(full.score).toBeGreaterThan(partial.score);
  });

  it("scales down a posting that matches fewer than FULL_EVIDENCE_SKILLS skills", () => {
    const noTitle: SkillProfile = {
      skills: ["typescript", "react", "aws"],
      roleKeywords: [],
      categories: [],
    };
    const one = scorer.score(noTitle, posting({ description: "TypeScript." }));
    const three = scorer.score(noTitle, posting({ description: "TypeScript, React, AWS." }));
    expect(three.score).toBe(100);
    expect(one.score).toBe(Math.round(100 / FULL_EVIDENCE_SKILLS));
  });

  it("uses skills alone when the profile has no role keywords", () => {
    const noTitle: SkillProfile = { ...profile, roleKeywords: [] };
    const result = scorer.score(
      noTitle,
      posting({ title: "Anything", description: "TypeScript, React, Go, AWS." }),
    );
    // 2 of 4 posting skills matched, 2 of 3 evidence: 0.5 * (2/3).
    expect(result.score).toBe(33);
  });

  it("gives half title credit per role keyword, full credit at two", () => {
    const kw: SkillProfile = { skills: [], roleKeywords: ["platform", "backend"], categories: [] };
    expect(scorer.score(kw, posting({ title: "Platform Engineer" })).score).toBe(20);
    expect(scorer.score(kw, posting({ title: "Backend Platform Engineer" })).score).toBe(40);
    expect(scorer.score(kw, posting({ title: "Account Executive" })).score).toBe(0);
  });

  it("matches role keywords across hyphenated titles", () => {
    const kw: SkillProfile = {
      skills: [],
      roleKeywords: ["full stack", "backend"],
      categories: [],
    };
    expect(scorer.score(kw, posting({ title: "Senior Full-Stack Engineer" })).score).toBe(20);
    expect(scorer.score(kw, posting({ title: "Back-end Engineer" })).score).toBe(20);
  });

  it("always counts a skill you have, even outside your skill areas", () => {
    const categories = new Map([
      ["python", "engineering"],
      ["go", "engineering"],
      ["aws", "cloud"],
      ["tax", "finance"],
    ]);
    const scoped = new HeuristicScorer(["Python", "Go", "AWS", "tax"], categories);
    const p: SkillProfile = { skills: ["python", "go", "aws"], roleKeywords: [], categories: [] };
    const result = scoped.score(p, posting({ description: "Python and AWS, tax-free perks." }));
    expect(result.matchedSkills.sort()).toEqual(["aws", "python"]);
    expect(result.missingSkills).toEqual([]);
  });

  it("doesn't give title credit for a keyword inside another word", () => {
    const kw: SkillProfile = { skills: [], roleKeywords: ["staff", "data"], categories: [] };
    expect(scorer.score(kw, posting({ title: "Staffing Coordinator, Database Team" })).score).toBe(
      0,
    );
  });

  it("ignores posting skills outside the profile's skill areas", () => {
    const categories = new Map([
      ["typescript", "engineering"],
      ["react", "engineering"],
      ["aws", "engineering"],
      ["onboarding", "people"],
      ["tax", "finance"],
    ]);
    const scoped = new HeuristicScorer(
      ["TypeScript", "React", "AWS", "onboarding", "tax"],
      categories,
    );
    const p: SkillProfile = {
      skills: ["typescript", "react", "aws"],
      roleKeywords: [],
      categories: [],
    };
    const result = scoped.score(
      p,
      posting({ description: "TypeScript, React and AWS. Great onboarding and tax-free perks." }),
    );
    expect(result.score).toBe(100);
    expect(result.missingSkills).toEqual([]);
  });

  it("counts every posting skill when the profile has no area with enough skills", () => {
    const categories = new Map([
      ["typescript", "engineering"],
      ["tax", "finance"],
    ]);
    const scoped = new HeuristicScorer(["TypeScript", "tax"], categories);
    const p: SkillProfile = { skills: ["typescript"], roleKeywords: [], categories: [] };
    expect(scoped.score(p, posting({ description: "TypeScript and tax." })).missingSkills).toEqual([
      "tax",
    ]);
  });

  it("builds from a skill catalog, falling back to the default dictionary when it's empty", () => {
    const fromEmpty = HeuristicScorer.fromCatalog({ listSkills: () => [] });
    const p: SkillProfile = { skills: ["typescript"], roleKeywords: [], categories: [] };
    expect(fromEmpty.score(p, posting({ description: "TypeScript" })).matchedSkills).toEqual([
      "typescript",
    ]);
    const fromCatalog = HeuristicScorer.fromCatalog({
      listSkills: () => [{ name: "Elixir", category: "engineering" }],
    });
    expect(
      fromCatalog.score(p, posting({ description: "TypeScript, Elixir" })).matchedSkills,
    ).toEqual([]);
  });

  it("matches a posting's aliases from the catalog", () => {
    const catalog = HeuristicScorer.fromCatalog({
      listSkills: () => [{ name: "kubernetes", category: "engineering" }],
      getSkillAliasMap: () => new Map([["k8s", "kubernetes"]]),
    });
    const p: SkillProfile = { skills: ["kubernetes"], roleKeywords: [], categories: [] };
    expect(catalog.score(p, posting({ description: "We run k8s." })).matchedSkills).toEqual([
      "kubernetes",
    ]);
  });

  describe("field packs", () => {
    const skills = [
      { name: "typescript", category: "engineering" },
      { name: "react", category: "engineering" },
      { name: "sql", category: "data" },
      { name: "venipuncture", category: "veterinary" },
      { name: "veterinary anesthesia", category: "veterinary" },
    ];
    const catalog = (fieldPacks?: string) =>
      HeuristicScorer.fromCatalog({
        listSkills: () => skills,
        getSetting: (key) => (key === "fieldPacks" ? fieldPacks : undefined),
      });
    const eng: SkillProfile = { skills: ["typescript", "react"], roleKeywords: [], categories: [] };
    const job = posting({ description: "TypeScript, React, SQL, venipuncture" });

    it("leaves opt-in packs out of the dictionary by default", () => {
      expect(catalog().score(eng, job).missingSkills).toEqual([]);
      expect(catalog(undefined).score(eng, job)).toEqual(catalog("{}").score(eng, job));
    });

    it("counts an included pack as one of your areas", () => {
      const result = catalog('{"data":"include"}').score(eng, job);
      expect(result.missingSkills).toEqual(["sql"]);
    });

    it("ignores an excluded pack's skills, even ones you have", () => {
      const result = catalog('{"engineering":"exclude"}').score(eng, job);
      expect(result.matchedSkills).toEqual([]);
      expect(result.score).toBe(0);
    });

    it("matches an opt-in pack once it's included", () => {
      const vet: SkillProfile = {
        skills: ["venipuncture", "veterinary anesthesia"],
        roleKeywords: [],
        categories: [],
      };
      expect(catalog().score(vet, job).matchedSkills).toEqual([]);
      expect(catalog('{"veterinary":"include"}').score(vet, job).matchedSkills).toEqual([
        "venipuncture",
      ]);
    });
  });

  it("rewards a role-keyword match in the title", () => {
    const withTitle = scorer.score(
      profile,
      posting({ title: "Frontend Engineer", description: "TypeScript, Go." }),
    );
    const withoutTitle = scorer.score(
      profile,
      posting({ title: "Data Scientist", description: "TypeScript, Go." }),
    );
    expect(withTitle.score).toBeGreaterThan(withoutTitle.score);
  });
});

describe("REMOTE_PENALTY_FACTOR", () => {
  it("is 0.6", () => {
    expect(REMOTE_PENALTY_FACTOR).toBe(0.6);
  });
});

describe("applyRemotePenalty", () => {
  const cases: Array<[number, number]> = [
    [100, Math.round(100 * REMOTE_PENALTY_FACTOR)],
    [80, Math.round(80 * REMOTE_PENALTY_FACTOR)],
    [50, Math.round(50 * REMOTE_PENALTY_FACTOR)],
    [0, 0],
    [1, Math.round(1 * REMOTE_PENALTY_FACTOR)],
  ];

  for (const [input, expected] of cases) {
    it(`score ${input} → ${expected}`, () => {
      const result = { score: input, matchedSkills: ["ts"], missingSkills: [] };
      expect(applyRemotePenalty(result).score).toBe(expected);
    });
  }

  it("does not modify matchedSkills or missingSkills", () => {
    const result = { score: 80, matchedSkills: ["typescript"], missingSkills: ["go"] };
    const penalized = applyRemotePenalty(result);
    expect(penalized.matchedSkills).toEqual(["typescript"]);
    expect(penalized.missingSkills).toEqual(["go"]);
  });

  it("clamped score is never negative", () => {
    expect(applyRemotePenalty({ score: 0, matchedSkills: [], missingSkills: [] }).score).toBe(0);
  });

  it("a strong on-site score (90) penalized still exceeds a weak unpenalized score (40)", () => {
    const strongOnSite = applyRemotePenalty({ score: 90, matchedSkills: [], missingSkills: [] });
    expect(strongOnSite.score).toBeGreaterThan(40);
  });

  it("preserves optional rationale field when present", () => {
    const result = {
      score: 80,
      matchedSkills: ["typescript"],
      missingSkills: ["go"],
      rationale: "Strong TypeScript match",
    };
    const penalized = applyRemotePenalty(result);
    expect(penalized.rationale).toBe("Strong TypeScript match");
  });
});

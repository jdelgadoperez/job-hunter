import skillAdditions from "@app/domain/data/skill-additions.json";
import skillSeed from "@app/domain/data/skill-seed.json";
import { normalizeSkill } from "@app/domain/normalize";
import type { JobPosting, SkillProfile } from "@app/domain/types";
import { buildProfile } from "@app/profile/build-profile";
import { suggestRoleKeywords } from "@app/profile/suggest-role-keywords";
import { describe, expect, it } from "vitest";
import { HeuristicScorer } from "./heuristic-scorer";

/**
 * Step 1 scoring against the shipped dictionary for more than one job family. Every user shares the
 * dictionary, the title vocabulary and the prompts, so a change aimed at one field must rank that
 * field's roles sensibly without moving another field's scores.
 */

/** The shipped dictionary (seed + curated additions up to `version`), as the repository holds it. */
function catalogUpTo(version: number) {
  const skills = [...skillSeed.skills, ...skillAdditions.skills.filter((s) => s.since <= version)];
  return {
    dictionary: skills.map((s) => s.name),
    categories: new Map(skills.map((s) => [normalizeSkill(s.name), s.category])),
    aliases: new Map(
      skillAdditions.aliases
        .filter((a) => a.since <= version)
        .map((a) => [normalizeSkill(a.alias), normalizeSkill(a.skill)]),
    ),
  };
}

function scorerFor(catalog: ReturnType<typeof catalogUpTo>): HeuristicScorer {
  return new HeuristicScorer(catalog.dictionary, catalog.categories, catalog.aliases);
}

function profileFrom(
  resumeText: string,
  roleKeywords: string[],
  catalog: ReturnType<typeof catalogUpTo>,
): SkillProfile {
  return buildProfile({
    resumeText,
    roleKeywords,
    dictionary: catalog.dictionary,
    aliases: catalog.aliases,
  });
}

const posting = (title: string, description: string): JobPosting =>
  ({ title, description }) as JobPosting;

const PM_RESUME = `Alex Example
## Experience
### Senior Product Manager, Growth — Acme SaaS (2021–present)
- Owned the onboarding and activation roadmap for a B2B SaaS product
- Ran 30+ A/B tests with Amplitude and Optimizely, lifting activation 18%
- Wrote PRDs and user stories; partnered with engineering, design and data science
- Defined OKRs; presented quarterly product strategy to executives
### Product Manager — Beta Fintech (2018–2021)
- Led product discovery through customer interviews and usability testing
- Launched payments from MVP to GA with go-to-market partners
- Used SQL and Looker for product analytics and funnel analysis
### Associate Product Manager — Gamma Health (2016–2018)
- Ran sprint planning in Jira with an agile scrum team; stakeholder management across ops
## Skills
Product: roadmapping, prioritization, PRDs, experimentation, pricing strategy
Tools: Jira, Confluence, Amplitude, Mixpanel, Looker, SQL, Figma, Productboard, Miro`;

const PM_POSTINGS = {
  growthPm: posting(
    "Senior Product Manager, Growth",
    "Own the growth roadmap. Run experiments and A/B tests, define OKRs, write PRDs. Use SQL, Amplitude and Looker. Drive product discovery through customer interviews. Stakeholder management.",
  ),
  payments: posting(
    "Product Manager, Payments",
    "Own the payments product strategy and roadmap. Gather requirements, write user stories, prioritize the backlog in Jira. Comfortable with SQL.",
  ),
  directorPm: posting(
    "Director, Product Management",
    "Set product vision and strategy for the platform. Roadmapping, prioritization, OKRs, stakeholder management.",
  ),
  backend: posting(
    "Senior Software Engineer, Backend",
    "Build services in TypeScript and Node.js on AWS. PostgreSQL, Kubernetes, Terraform, GitHub Actions. Agile team, Jira.",
  ),
  productMarketing: posting(
    "Product Marketing Manager",
    "Own positioning and go-to-market launches. Competitive analysis, content marketing, product marketing, HubSpot.",
  ),
  sales: posting(
    "Account Executive",
    "Sell SaaS to mid-market buyers. Salesforce, pipeline management, negotiation.",
  ),
};

const ENG_RESUME = `Sam Example
### Senior Software Engineer, Platform — Acme (2021–present)
- Built event-driven microservices in TypeScript and Node.js on AWS (Lambda, SQS, DynamoDB)
- Ran Kubernetes workloads provisioned with Terraform; CI/CD in GitHub Actions
- Mentored engineers through code review and pairing on an agile team
- Owned the platform roadmap and prioritization with product; ran experiments and set quarterly OKRs
### Software Engineer, Backend — Beta (2017–2021)
- NestJS and PostgreSQL APIs with GraphQL; React front ends; Docker; observability with Datadog
Skills: TypeScript, Node.js, NestJS, React, PostgreSQL, AWS, Terraform, Kubernetes, Docker, Python`;

const ENG_POSTINGS = [
  posting(
    "Senior Backend Engineer",
    "TypeScript, Node.js, PostgreSQL and AWS. Event-driven architecture with SQS. Work with product managers on the roadmap, prioritization and experiments; write technical requirements.",
  ),
  posting(
    "Staff Platform Engineer",
    "Kubernetes, Terraform, Go and Python. Own the platform roadmap with stakeholder management across teams. A/B tests via LaunchDarkly. Agile, Jira.",
  ),
  posting(
    "Full Stack Engineer",
    "React, Node.js, GraphQL. Partner with design on user research, prototyping and Figma handoffs. Ship MVPs, measure funnel analysis in Amplitude.",
  ),
  posting(
    "Product Manager, Platform",
    "Own the roadmap and prioritization, run experiments, write PRDs and OKRs, lead customer interviews, use SQL.",
  ),
  posting("Account Executive", "Salesforce, negotiation, pipeline management, Jira."),
];

describe("step 1 scoring for a product manager", () => {
  const catalog = catalogUpTo(skillAdditions.version);
  const keywords = suggestRoleKeywords(PM_RESUME);
  const profile = profileFrom(PM_RESUME, keywords, catalog);
  const scorer = scorerFor(catalog);
  const scores = Object.fromEntries(
    Object.entries(PM_POSTINGS).map(([key, p]) => [key, scorer.score(profile, p).score]),
  ) as Record<keyof typeof PM_POSTINGS, number>;

  it("suggests the PM role family and seniority from the resume's titles", () => {
    expect(keywords).toEqual(expect.arrayContaining(["product manager", "senior", "growth"]));
  });

  it("recognizes the PM skills the resume states", () => {
    expect(profile.skills).toEqual(
      expect.arrayContaining([
        "a/b testing",
        "prd",
        "experimentation",
        "customer discovery",
        "roadmapping",
        "optimizely",
        "productboard",
        "funnel analysis",
      ]),
    );
  });

  it("ranks product manager roles above other fields", () => {
    const pmRoles = [scores.growthPm, scores.payments, scores.directorPm];
    const otherRoles = [scores.backend, scores.productMarketing, scores.sales];
    expect(Math.min(...pmRoles)).toBeGreaterThan(Math.max(...otherRoles));
    expect(scores.growthPm).toBeGreaterThanOrEqual(80);
    expect(scores.sales).toBe(0);
  });
});

describe("step 1 scoring for an engineer", () => {
  const before = catalogUpTo(2);
  const after = catalogUpTo(skillAdditions.version);
  const keywords = ["senior", "software engineer", "backend", "platform", "full stack"];

  // ENG_RESUME deliberately uses words PMs use too (roadmap, prioritization, experiments, OKRs):
  // version 3 must not turn those into product skills for an engineer.
  it("is unchanged by the product-management dictionary additions (version 3)", () => {
    const oldProfile = profileFrom(ENG_RESUME, keywords, before);
    const newProfile = profileFrom(ENG_RESUME, keywords, after);
    const oldScores = ENG_POSTINGS.map((p) => scorerFor(before).score(oldProfile, p).score);
    const newScores = ENG_POSTINGS.map((p) => scorerFor(after).score(newProfile, p).score);
    expect(newScores).toEqual(oldScores);
  });

  it("still ranks engineering roles above product and sales roles", () => {
    const profile = profileFrom(ENG_RESUME, keywords, after);
    const [backend, platform, fullStack, pm, sales] = ENG_POSTINGS.map(
      (p) => scorerFor(after).score(profile, p).score,
    );
    expect(Math.min(backend ?? 0, platform ?? 0, fullStack ?? 0)).toBeGreaterThan(
      Math.max(pm ?? 0, sales ?? 0),
    );
  });
});

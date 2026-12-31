import skillAdditions from "@app/domain/data/skill-additions.json";
import skillSeed from "@app/domain/data/skill-seed.json";
import { activeSkills, includedPacks, type PackModes, suggestPacks } from "@app/domain/field-packs";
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

/**
 * The shipped dictionary (seed + curated additions up to `version`), as the repository holds it,
 * limited to the field packs `modes` leaves on (opt-in packs are off by default).
 */
function catalogUpTo(version: number, modes: PackModes = {}) {
  const all = [...skillSeed.skills, ...skillAdditions.skills.filter((s) => s.since <= version)];
  const skills = activeSkills(all, modes);
  return {
    modes,
    allCategories: new Map(all.map((s) => [normalizeSkill(s.name), s.category])),
    allNames: all.map((s) => s.name),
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
  return new HeuristicScorer(
    catalog.dictionary,
    catalog.categories,
    catalog.aliases,
    includedPacks(catalog.modes),
  );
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
  it("is unchanged by the veterinary pack (version 4) while it's off", () => {
    const v3 = catalogUpTo(3);
    const oldProfile = profileFrom(ENG_RESUME, keywords, v3);
    const newProfile = profileFrom(ENG_RESUME, keywords, after);
    expect(newProfile.skills).toEqual(oldProfile.skills);
    const oldScores = ENG_POSTINGS.map((p) => scorerFor(v3).score(oldProfile, p).score);
    const newScores = ENG_POSTINGS.map((p) => scorerFor(after).score(newProfile, p).score);
    expect(newScores).toEqual(oldScores);
  });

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

describe("step 1 scoring with the veterinary pack off by default", () => {
  it("leaves a product manager's profile and scores unchanged (version 3 → 4)", () => {
    const v3 = catalogUpTo(3);
    const v4 = catalogUpTo(4);
    const keywords = suggestRoleKeywords(PM_RESUME);
    const oldProfile = profileFrom(PM_RESUME, keywords, v3);
    const newProfile = profileFrom(PM_RESUME, keywords, v4);
    expect(newProfile.skills).toEqual(oldProfile.skills);
    const postings = Object.values(PM_POSTINGS);
    expect(postings.map((p) => scorerFor(v4).score(newProfile, p).score)).toEqual(
      postings.map((p) => scorerFor(v3).score(oldProfile, p).score),
    );
  });
});

const VET_RESUME = `Riley Example, CVT
## Experience
### Credentialed Veterinary Technician — Example Animal Hospital (2016–present)
- Anesthetic monitoring for surgical and dental procedures; dental prophylaxis
- Venipuncture, IV catheter placement and fluid therapy; in-house diagnostics including hematology, cytology and urinalysis
- Veterinary triage for walk-in emergencies; discharge instructions and medication counseling
- Fear Free certified; low-stress handling and animal restraint for small animal and exotics patients
- Kept patient records in ezyVet
## Licenses and certifications
Certified Veterinary Technician, passed the VTNE; RECOVER certified`;

const VET_POSTINGS = {
  virtualCare: posting(
    "Virtual Care Veterinary Technician (Remote)",
    "Credentialed veterinary technician (CVT, RVT or LVT) for veterinary telemedicine: veterinary triage and client education for pet owners, Fear Free handling advice, and follow-up on anesthesia and dentistry recovery.",
  ),
  claims: posting(
    "Pet Insurance Claims Specialist",
    "Review pet insurance claims against veterinary medical records. Veterinary technician background (LVT/RVT) preferred; knowledge of veterinary pharmacology, hematology, cytology and small animal medicine.",
  ),
  backend: posting(
    "Senior Software Engineer, Backend",
    "TypeScript and Node.js on AWS. Triage incoming bugs, keep medical records systems HIPAA-compliant. Perks: pet insurance, virtual care benefits.",
  ),
  sales: PM_POSTINGS.sales,
  customerSuccess: posting(
    "Customer Success Manager",
    "Own onboarding and customer retention for SaaS accounts. Zendesk, churn reduction, escalation management.",
  ),
};

describe("step 1 scoring for a veterinary technician", () => {
  const keywords = ["veterinary technician", "claims"];

  it("suggests turning the veterinary pack on from the resume", () => {
    const off = catalogUpTo(4);
    const found = suggestPacks(
      [...new Set(profileFrom(VET_RESUME, [], { ...off, dictionary: off.allNames }).skills)],
      off.allCategories,
      off.modes,
    );
    expect(found.map((s) => s.pack)).toEqual(["veterinary"]);
    expect(found[0]?.skills).toEqual(
      expect.arrayContaining(["credentialed veterinary technician", "venipuncture", "vtne"]),
    );
  });

  it("recognizes the resume's credentials and clinical skills once the pack is on", () => {
    const on = catalogUpTo(4, { veterinary: "include" });
    expect(profileFrom(VET_RESUME, keywords, on).skills).toEqual(
      expect.arrayContaining([
        "credentialed veterinary technician",
        "vtne",
        "veterinary anesthesia",
        "veterinary dentistry",
        "venipuncture",
        "iv catheter placement",
        "veterinary triage",
        "fear free",
        "recover cpr",
        "ezyvet",
      ]),
    );
  });

  it("ranks veterinary roles above other fields", () => {
    const on = catalogUpTo(4, { veterinary: "include" });
    const profile = profileFrom(VET_RESUME, keywords, on);
    const scores = Object.fromEntries(
      Object.entries(VET_POSTINGS).map(([key, p]) => [key, scorerFor(on).score(profile, p).score]),
    ) as Record<keyof typeof VET_POSTINGS, number>;
    expect(Math.min(scores.virtualCare, scores.claims)).toBeGreaterThan(
      Math.max(scores.backend, scores.sales, scores.customerSuccess),
    );
    expect(scores.virtualCare).toBeGreaterThanOrEqual(60);
  });

  it("doesn't match everyday phrases (bug triage, pet insurance perks) as veterinary skills", () => {
    const on = catalogUpTo(4, { veterinary: "include" });
    const profile = profileFrom(VET_RESUME, keywords, on);
    expect(scorerFor(on).score(profile, VET_POSTINGS.backend).matchedSkills).toEqual([]);
  });
});

const NONPROFIT_RESUME = `Jordan Example, CFRE
## Experience
### Development Manager — Example Community Foundation (2018–present)
- Ran the annual fund and a major gifts portfolio; donor stewardship for 200 households
- Wrote grant proposals and handled grant reporting for foundation and federal grants
- Volunteer recruitment for community outreach events; kept the donor database in Raiser’s Edge
### Program Coordinator — Example Food Access Project (2014–2018)
- Built the program logic model and ran program evaluation with partner agencies`;

const NONPROFIT_POSTINGS = {
  grants: posting(
    "Grants Manager",
    "Lead grant writing and grants management for a national nonprofit: foundation relations, grant reporting and program evaluation with program staff.",
  ),
  development: posting(
    "Major Gifts Officer (Remote)",
    "Own a portfolio of major donors: donor cultivation, donor stewardship and planned giving. Raiser's Edge experience and CFRE preferred.",
  ),
  backend: posting(
    "Senior Software Engineer, Backend",
    "TypeScript and Node.js on AWS for a Series B startup. Grant database permissions safely, monitor and evaluate services. Perks: paid volunteer days and donation matching.",
  ),
  softwareDirector: posting(
    "Director of Development",
    "Lead software development teams shipping TypeScript services on AWS with Kubernetes. Annual planning and budgeting.",
  ),
  sales: PM_POSTINGS.sales,
};

describe("step 1 scoring for nonprofit work", () => {
  const keywords = ["grants manager", "major gifts officer"];

  it.each([
    ["an engineer", ENG_RESUME, ENG_POSTINGS],
    ["a product manager", PM_RESUME, Object.values(PM_POSTINGS)],
  ])("leaves %s's profile and scores unchanged while the pack is off", (_who, resume, postings) => {
    const [v4, v5] = [catalogUpTo(4), catalogUpTo(5)];
    const roles = suggestRoleKeywords(resume);
    const [oldProfile, newProfile] = [v4, v5].map((c) => profileFrom(resume, roles, c));
    expect(newProfile?.skills).toEqual(oldProfile?.skills);
    const scores = (catalog: typeof v4) => {
      const profile = profileFrom(resume, roles, catalog);
      return postings.map((p) => scorerFor(catalog).score(profile, p).score);
    };
    expect(scores(v5)).toEqual(scores(v4));
  });

  it("suggests the pack from a nonprofit resume, and not from the other fields' resumes", () => {
    const off = catalogUpTo(5);
    const suggested = (resume: string) =>
      suggestPacks(
        [...new Set(profileFrom(resume, [], { ...off, dictionary: off.allNames }).skills)],
        off.allCategories,
        off.modes,
      ).map((s) => s.pack);
    expect(suggested(NONPROFIT_RESUME)).toEqual(["nonprofit"]);
    expect(suggested(ENG_RESUME)).toEqual([]);
    expect(suggested(PM_RESUME)).toEqual([]);
    expect(suggested(VET_RESUME)).toEqual(["veterinary"]);
    // Finance, startup, sales and hardware wording that only sounds like nonprofit work.
    const lookalikes =
      "Hedge fund accounting; Series B fundraising; equity grant management; prospect research for " +
      "outbound sales; plasma donor retention; PLC logic models; model monitoring and evaluation";
    expect(suggested(lookalikes)).toEqual([]);
  });

  it("recognizes the resume's skills and ranks nonprofit roles above other fields", () => {
    const on = catalogUpTo(5, { nonprofit: "include" });
    const profile = profileFrom(NONPROFIT_RESUME, keywords, on);
    expect(profile.skills).toEqual(
      expect.arrayContaining([
        "annual giving",
        "major gifts",
        "donor stewardship",
        "grant writing",
        "grants management",
        "volunteer management",
        "raiser's edge",
        "program logic models",
        "cfre",
      ]),
    );
    const score = (p: JobPosting) => scorerFor(on).score(profile, p);
    const { grants, development, ...others } = NONPROFIT_POSTINGS;
    expect(Math.min(score(grants).score, score(development).score)).toBeGreaterThan(
      Math.max(...Object.values(others).map((p) => score(p).score)),
    );
    expect(score(grants).score).toBeGreaterThanOrEqual(60);
    // "Grant permissions", "volunteer days" and a software "Director of Development" aren't nonprofit work.
    expect(score(others.backend).matchedSkills).toEqual([]);
    expect(score(others.softwareDirector).matchedSkills).toEqual([]);
  });
});

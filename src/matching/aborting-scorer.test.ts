import type { JobPosting, SkillProfile } from "@app/domain/types";
import { describe, expect, it } from "vitest";
import { createAbortingScorer } from "./aborting-scorer";
import { FakeLlmClient } from "./llm-client";
import type { LlmMatchPayload } from "./llm-schema";

const profile: SkillProfile = {
  skills: ["typescript", "react"],
  roleKeywords: ["frontend engineer"],
  categories: [],
};

const posting: JobPosting = {
  id: "1",
  company: "Acme",
  title: "Frontend Engineer",
  url: "https://example.com/1",
  source: "test",
  description: "TypeScript, React, Go.",
  fetchedAt: new Date(0),
};

const goodPayload: LlmMatchPayload = {
  score: 88,
  matchedSkills: ["typescript", "react"],
  missingSkills: ["go"],
  rationale: "Strong overlap.",
};

function build(response: LlmMatchPayload | Error | Record<string, unknown>) {
  return createAbortingScorer({
    client: new FakeLlmClient(response as LlmMatchPayload),
    remoteOnly: false,
  });
}

describe("createAbortingScorer", () => {
  it("returns the LLM result on a valid payload", async () => {
    const result = await build(goodPayload).score(profile, posting);
    expect(result.score).toBe(goodPayload.score);
    expect(result.matchedSkills).toEqual(goodPayload.matchedSkills);
  });

  it("re-throws a usage-limit error so the run can abort", async () => {
    await expect(build(new Error("usage limit reached")).score(profile, posting)).rejects.toThrow(
      /usage limit/i,
    );
  });

  // A fallback here would be saved as a Claude score and never retried, so failures throw.
  it("throws on an ordinary error instead of falling back to the keyword score", async () => {
    await expect(build(new Error("network down")).score(profile, posting)).rejects.toThrow(
      /network down/,
    );
  });

  it("throws on a reply that doesn't match the score format", async () => {
    await expect(build({ nonsense: true }).score(profile, posting)).rejects.toThrow(
      /expected score format/,
    );
  });
});

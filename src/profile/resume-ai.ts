import { Anthropic } from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { noThinkingParam } from "@app/matching/thinking-config";
import { z } from "zod";

/** Dictionary categories Claude may assign to a skill (mirrors the seed's categories). */
export const SKILL_CATEGORIES = [
  "engineering",
  "data",
  "design",
  "security",
  "product",
  "operations",
  "people",
  "sales",
  "marketing",
  "finance",
  "legal",
  "healthcare",
  "education",
  "content",
  "customer",
] as const;

export const ResumeAiPayloadSchema = z
  .object({
    skills: z.array(
      z
        .object({
          name: z.string(),
          category: z.enum(SKILL_CATEGORIES),
          evidence: z.string(),
        })
        .strict(),
    ),
    titleKeywords: z.array(z.string()),
  })
  .strict();

export type ResumeAiPayload = z.infer<typeof ResumeAiPayloadSchema>;

/** The resume-parsing seam: production calls Claude, tests use `FakeResumeAiClient`. */
export interface ResumeAiClient {
  parse(resumeText: string): Promise<ResumeAiPayload>;
}

export const RESUME_AI_INSTRUCTIONS = `You extract skills from a resume for a job-search tool that matches the candidate against job postings.

Return:
- skills: every concrete skill the resume itself claims, in whatever field the candidate works — tools, software, platforms, languages, methods, and named practices (e.g. "PostgreSQL", "Figma", "Salesforce", "A/B testing", "roadmapping", "mentoring"). For each:
  - name: the common short name (e.g. "NestJS", "Amplitude", "Google Ads").
  - category: the closest category from the allowed list.
  - evidence: a short quote copied exactly from the resume that shows the skill (a few words, verbatim).
  Only include skills the resume states. Do not infer skills from job titles, employers, or what a role "usually" needs. Skip soft traits like "team player".
- titleKeywords: short words or phrases from the candidate's job titles that describe their role focus — the specialty within their field (e.g. "backend", "growth", "payments", "brand", "enterprise"), plus the role family when it's more specific than a bare noun (e.g. "product manager", "product designer", "data analyst", "account executive"). Leave out seniority words (senior, staff, lead, principal, director, head of) and bare nouns that fit any field ("engineer", "manager", "specialist"). At most 6.`;

const MAX_TOKENS = 4096;
/** The upload waits on this call, so fail fast and fall back to keywords instead of hanging. */
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_RETRIES = 1;

/** Production client: one structured-output call per resume. Smoke-tested only. */
export class AnthropicResumeAiClient implements ResumeAiClient {
  private readonly client: Anthropic;

  constructor(private readonly opts: { apiKey: string; model: string }) {
    this.client = new Anthropic({
      apiKey: opts.apiKey,
      timeout: REQUEST_TIMEOUT_MS,
      maxRetries: MAX_RETRIES,
    });
  }

  async parse(resumeText: string): Promise<ResumeAiPayload> {
    const response = await this.client.messages.parse({
      model: this.opts.model,
      max_tokens: MAX_TOKENS,
      ...noThinkingParam(this.opts.model),
      output_config: { effort: "low", format: zodOutputFormat(ResumeAiPayloadSchema) },
      system: RESUME_AI_INSTRUCTIONS,
      messages: [{ role: "user", content: `<resume>\n${resumeText}\n</resume>` }],
    });
    if (response.parsed_output === null) {
      throw new Error(`resume parse returned no output (stop_reason: ${response.stop_reason})`);
    }
    return response.parsed_output;
  }
}

/** Test double: a canned payload (or function of the text), or an Error to simulate a failure. */
export class FakeResumeAiClient implements ResumeAiClient {
  constructor(
    private readonly response: ResumeAiPayload | ((text: string) => ResumeAiPayload) | Error,
  ) {}

  async parse(resumeText: string): Promise<ResumeAiPayload> {
    if (this.response instanceof Error) throw this.response;
    return typeof this.response === "function" ? this.response(resumeText) : this.response;
  }
}

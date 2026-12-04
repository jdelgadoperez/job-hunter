import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnthropicResumeAiClient,
  FakeResumeAiClient,
  RESUME_AI_INSTRUCTIONS,
  type ResumeAiPayload,
  ResumeAiPayloadSchema,
} from "./resume-ai";

// Capture the Anthropic SDK surface the client touches, with no real network.
const sdk = vi.hoisted(() => ({ parse: vi.fn(), constructorArgs: undefined as unknown }));

vi.mock("@anthropic-ai/sdk", () => ({
  Anthropic: class {
    messages = { parse: sdk.parse };
    constructor(opts: unknown) {
      sdk.constructorArgs = opts;
    }
  },
}));

vi.mock("@anthropic-ai/sdk/helpers/zod", () => ({
  zodOutputFormat: () => ({ marker: "zod-format" }),
}));

const payload: ResumeAiPayload = {
  skills: [{ name: "NestJS", category: "engineering", evidence: "built with NestJS" }],
  titleKeywords: ["backend"],
};

describe("AnthropicResumeAiClient", () => {
  beforeEach(() => sdk.parse.mockReset());

  it("sends the resume with the instructions and returns the parsed output", async () => {
    sdk.parse.mockResolvedValue({ parsed_output: payload, stop_reason: "end_turn" });
    const client = new AnthropicResumeAiClient({ apiKey: "sk-test", model: "claude-x" });
    await expect(client.parse("Built with NestJS")).resolves.toEqual(payload);
    expect(sdk.constructorArgs).toEqual({ apiKey: "sk-test", timeout: 60_000, maxRetries: 1 });
    const request = sdk.parse.mock.calls[0]?.[0];
    expect(request.model).toBe("claude-x");
    expect(request.system).toBe(RESUME_AI_INSTRUCTIONS);
    expect(request.output_config.format).toEqual({ marker: "zod-format" });
    expect(request.messages[0].content).toBe("<resume>\nBuilt with NestJS\n</resume>");
  });

  it("throws when the model returns no structured output", async () => {
    sdk.parse.mockResolvedValue({ parsed_output: null, stop_reason: "max_tokens" });
    const client = new AnthropicResumeAiClient({ apiKey: "sk-test", model: "claude-x" });
    await expect(client.parse("x")).rejects.toThrow(/stop_reason: max_tokens/);
  });
});

describe("ResumeAiPayloadSchema", () => {
  it("rejects unknown categories and extra keys", () => {
    expect(ResumeAiPayloadSchema.safeParse(payload).success).toBe(true);
    const badCategory = {
      ...payload,
      skills: [{ name: "x", category: "wizardry", evidence: "x" }],
    };
    expect(ResumeAiPayloadSchema.safeParse(badCategory).success).toBe(false);
    expect(ResumeAiPayloadSchema.safeParse({ ...payload, extra: 1 }).success).toBe(false);
  });
});

describe("FakeResumeAiClient", () => {
  it("returns a canned payload, a computed one, or throws", async () => {
    await expect(new FakeResumeAiClient(payload).parse("x")).resolves.toBe(payload);
    const computed = new FakeResumeAiClient((text) => ({ skills: [], titleKeywords: [text] }));
    await expect(computed.parse("hi")).resolves.toEqual({ skills: [], titleKeywords: ["hi"] });
    await expect(new FakeResumeAiClient(new Error("boom")).parse("x")).rejects.toThrow("boom");
  });
});

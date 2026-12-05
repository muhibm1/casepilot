import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { CaseContext } from "./context.js";
import { DraftSchema, TriageSchema, type CaseModel, type Draft, type Triage, type Usage } from "./model.js";
import { SYSTEM_PROMPT, draftInstruction, newMarker, renderContext, reviseInstruction, triageInstruction } from "./prompts.js";
import { recordUsage } from "../trace/tracer.js";

export const DEFAULT_MODEL_ID = "claude-sonnet-5-5";

/**
 * The agent on the Anthropic API. Every call (triage, draft, the draft's second look) has a structured output schema so the
 * answer is a validated object, never free text we parse by hand. The system prompt is the first and
 * cached block; the case context sits after it, inside a fence with a per-run random marker.
 */
export class AnthropicCaseModel implements CaseModel {
  readonly name: string;
  private readonly client: Anthropic;
  private readonly used: Usage = { calls: 0, input_tokens: 0, output_tokens: 0 };

  constructor(private readonly modelId: string = process.env.CASEPILOT_MODEL ?? DEFAULT_MODEL_ID, client?: Anthropic) {
    this.client = client ?? new Anthropic();
    this.name = `anthropic:${modelId}`;
  }

  async triage(ctx: CaseContext): Promise<Triage> {
    const marker = newMarker();
    return this.ask(TriageSchema, `${renderContext(ctx, marker)}\n\n${triageInstruction()}`);
  }

  async draft(ctx: CaseContext, triage: Triage): Promise<Draft> {
    const marker = newMarker();
    return this.ask(DraftSchema, `${renderContext(ctx, marker)}\n\n${draftInstruction(triage)}`);
  }

  async revise(ctx: CaseContext, triage: Triage, draft: Draft): Promise<Draft> {
    const marker = newMarker();
    return this.ask(DraftSchema, `${renderContext(ctx, marker)}\n\n${reviseInstruction(triage, draft)}`);
  }

  private async ask<T extends typeof TriageSchema | typeof DraftSchema>(schema: T, user: string): Promise<T extends typeof TriageSchema ? Triage : Draft> {
    const response = await this.client.messages.parse({
      model: this.modelId,
      max_tokens: 4000,
      system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: user }],
      output_config: { format: zodOutputFormat(schema) },
    });
    this.used.calls += 1;
    this.used.input_tokens += response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0);
    this.used.output_tokens += response.usage.output_tokens;
    recordUsage({ input_tokens: response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0), output_tokens: response.usage.output_tokens });
    if (response.stop_reason === "refusal") throw new Error("The model declined this request (stop_reason refusal).");
    if (response.stop_reason === "max_tokens") throw new Error("The model ran out of output tokens before finishing.");
    if (!response.parsed_output) throw new Error("The model's answer did not match the schema.");
    return response.parsed_output as T extends typeof TriageSchema ? Triage : Draft;
  }

  usage(): Usage {
    return { ...this.used };
  }
}

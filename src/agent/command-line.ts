import { spawn } from "node:child_process";
import { z } from "zod";
import type { CaseContext } from "./context.js";
import { DraftSchema, TriageSchema, type CaseModel, type Draft, type Triage, type Usage } from "./model.js";
import { SYSTEM_PROMPT, draftInstruction, newMarker, renderContext, reviseInstruction, triageInstruction } from "./prompts.js";
import { recordUsage } from "../trace/tracer.js";

export const DEFAULT_CLI_MODEL = "sonnet";
export const DEFAULT_CLI_TIMEOUT_MS = 180_000;

export interface CommandLineOptions {
  /** Model alias or id handed to `claude --model`. */
  model?: string;
  /** Per-call limit; the child is killed when it passes. */
  timeoutMs?: number;
  /** The executable to run. Looked up on PATH. */
  command?: string;
}

/**
 * The agent through the local `claude` command, run non-interactively (`claude -p`). Same prompts, same
 * schemas and same fence as the API route. The child gets no tools, no MCP servers and no saved session,
 * so it can only read the prompt and answer; the answer must validate against the schema or the call
 * fails and nothing is proposed. The model still only proposes: a person approves.
 */
/**
 * The schema handed to `claude --json-schema`. zod adds a `$schema` key naming draft 2020-12, which the command
 * cannot resolve and refuses ("no schema with key or ref"), so it is left out; the rest is plain JSON Schema.
 */
export function cliSchema(schema: z.ZodType): string {
  const { $schema: _omitted, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return JSON.stringify(rest);
}

export class CommandLineModel implements CaseModel {
  readonly name: string;
  private readonly modelId: string;
  private readonly timeoutMs: number;
  private readonly command: string;
  private readonly used: Usage = { calls: 0, input_tokens: 0, output_tokens: 0 };

  constructor(opts: CommandLineOptions = {}) {
    this.modelId = opts.model ?? process.env.CASEPILOT_CLI_MODEL ?? DEFAULT_CLI_MODEL;
    const envTimeout = Number(process.env.CASEPILOT_CLI_TIMEOUT_MS);
    this.timeoutMs = opts.timeoutMs ?? (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : DEFAULT_CLI_TIMEOUT_MS);
    this.command = opts.command ?? "claude";
    this.name = `cli:${this.modelId}`;
  }

  async triage(ctx: CaseContext): Promise<Triage> {
    return this.ask(TriageSchema, `${renderContext(ctx, newMarker())}\n\n${triageInstruction()}`);
  }

  async draft(ctx: CaseContext, triage: Triage): Promise<Draft> {
    return this.ask(DraftSchema, `${renderContext(ctx, newMarker())}\n\n${draftInstruction(triage)}`);
  }

  async revise(ctx: CaseContext, triage: Triage, draft: Draft): Promise<Draft> {
    return this.ask(DraftSchema, `${renderContext(ctx, newMarker())}\n\n${reviseInstruction(triage, draft)}`);
  }

  private async ask<S extends z.ZodType>(schema: S, user: string): Promise<z.infer<S>> {
    const args = [
      "-p", "--output-format", "json",
      "--json-schema", cliSchema(schema),
      "--model", this.modelId,
      "--system-prompt", SYSTEM_PROMPT,
      "--tools", "",
      "--strict-mcp-config",
      "--setting-sources", "",
      "--no-session-persistence",
    ];
    const out = await this.run(args, user);
    this.used.calls += 1;
    let envelope: unknown;
    try { envelope = JSON.parse(out); } catch { throw new Error("The claude command did not return JSON."); }
    if (typeof envelope !== "object" || envelope === null) throw new Error("The claude command returned an unexpected shape.");
    const env = envelope as { is_error?: unknown; structured_output?: unknown; result?: unknown; usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } };
    const u = env.usage;
    if (u) {
      this.used.input_tokens += (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      this.used.output_tokens += u.output_tokens ?? 0;
      recordUsage({ input_tokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output_tokens: u.output_tokens ?? 0 });
    }
    if (env.is_error === true) throw new Error("The claude command reported an error.");
    let payload: unknown = env.structured_output;
    if (payload === undefined && typeof env.result === "string") {
      try { payload = JSON.parse(env.result); } catch { payload = undefined; }
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new Error("The model's answer did not match the schema.");
    return parsed.data;
  }

  usage(): Usage {
    return { ...this.used };
  }

  private run(args: string[], stdin: string): Promise<string> {
    return new Promise((resolve, reject) => {
      // Strip the API key so the command always runs on the local login, never on a key in the environment.
      const env = { ...process.env };
      delete env.ANTHROPIC_API_KEY;
      const child = spawn(this.command, args, { env, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let settled = false;
      const done = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn(); } };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        done(() => reject(new Error(`The claude command timed out after ${this.timeoutMs} ms.`)));
      }, this.timeoutMs);
      child.stdout.on("data", (d: Buffer) => { stdout += d.toString("utf8"); });
      child.stderr.resume();
      child.on("error", (e) => done(() => reject(new Error(`Could not run ${this.command}: ${e.message}`))));
      child.on("close", (code) => done(() => (code === 0 ? resolve(stdout) : reject(new Error(`The claude command exited with code ${code}.`)))));
      child.stdin.on("error", () => undefined);
      child.stdin.end(stdin);
    });
  }
}

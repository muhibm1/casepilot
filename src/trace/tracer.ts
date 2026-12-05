import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

/**
 * A record of every step one case took: Salesforce reads, model calls, policy checks. Spans hold
 * timings, token counts, record ids, rule ids and the values the rules decided, never customer text.
 */

export type SpanKind = "agent" | "step" | "model" | "tool" | "http" | "policy";

export interface Span {
  id: string;
  parent: string | null;
  kind: SpanKind;
  name: string;
  /** Milliseconds from the start of the trace. */
  start: number;
  durationMs: number;
  ok: boolean;
  /** Short error class or message head, never a full message that could carry case text. */
  error?: string;
  attrs: Record<string, string | number | boolean | string[] | null>;
}

export interface Usage { input_tokens: number; output_tokens: number }

const active = new AsyncLocalStorage<{ tracer: Tracer; span: Span }>();

export class Tracer {
  readonly traceId = randomBytes(16).toString("hex");
  readonly spans: Span[] = [];
  private readonly t0 = performance.now();

  /** Runs `fn` inside a new span, a child of whichever span is active where it is called. */
  async span<T>(kind: SpanKind, name: string, attrs: Span["attrs"], fn: () => Promise<T>): Promise<T> {
    const parent = active.getStore();
    const s: Span = { id: randomBytes(8).toString("hex"), parent: parent?.tracer === this ? parent.span.id : null, kind, name, start: performance.now() - this.t0, durationMs: 0, ok: true, attrs: { ...attrs } };
    this.spans.push(s);
    try {
      return await active.run({ tracer: this, span: s }, fn);
    } catch (err) {
      s.ok = false;
      s.error = errorLabel(err);
      throw err;
    } finally {
      s.durationMs = performance.now() - this.t0 - s.start;
    }
  }
}

/**
 * Runs `fn` inside a new span of whichever trace is active where it is called, or just runs it
 * when no trace is active. Wrappers built once can therefore serve traced and untraced runs alike.
 */
export function inSpan<T>(kind: SpanKind, name: string, attrs: Span["attrs"], fn: () => Promise<T>): Promise<T> {
  const cur = active.getStore();
  return cur ? cur.tracer.span(kind, name, attrs, fn) : fn();
}

/** Adds attributes to the span that is active right now, if any. */
export function annotate(attrs: Span["attrs"]): void {
  const cur = active.getStore();
  if (cur) Object.assign(cur.span.attrs, attrs);
}

/** Called by a model after each call, so tokens land on the call's own span even when calls run in parallel. */
export function recordUsage(u: Usage): void {
  const cur = active.getStore();
  if (!cur) return;
  const a = cur.span.attrs;
  a["gen_ai.usage.input_tokens"] = Number(a["gen_ai.usage.input_tokens"] ?? 0) + u.input_tokens;
  a["gen_ai.usage.output_tokens"] = Number(a["gen_ai.usage.output_tokens"] ?? 0) + u.output_tokens;
}

function errorLabel(err: unknown): string {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return msg.split("\n")[0]!.slice(0, 120);
}

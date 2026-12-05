import { createHash } from "node:crypto";
import type { CaseModel, Draft, Triage } from "../agent/model.js";
import type { SalesforceClient } from "../salesforce/client.js";
import type { ProposalStore } from "../proposals.js";
import type { PolicyViolation, WriteRequest } from "../types.js";
import { annotate, inSpan, type Span } from "./tracer.js";

/**
 * Wrappers that turn the agent's calls into spans. Each is built once and works with or without an
 * active trace: with none, every call passes straight through. None of them changes an argument or
 * a result, so a traced run behaves exactly like an untraced one.
 *
 * Span names follow the OpenTelemetry GenAI conventions ("chat", "execute_tool", "invoke_agent"),
 * which are still marked Development upstream. Every name used is written in this file, except the
 * agent span's in evals/run.ts, so a rename upstream is a change in those two places only.
 */

/** What a triage decided, as span attributes: rule ids and the values the rules set. */
export function triageAttrs(t: Triage): Span["attrs"] {
  return {
    "casepilot.category_rule": t.category_rule ?? null,
    "casepilot.category": t.category,
    "casepilot.priority_rule": t.priority_rule,
    "casepilot.priority": t.priority,
    "casepilot.escalation_rule": t.escalation_rule ?? null,
    "casepilot.escalate_to": t.escalate_to,
    "casepilot.duplicate_of": t.duplicate_of,
  };
}

/** What a draft proposed, without its text: the kinds of write, the cited articles, and a hash and length of the reply. */
export function draftAttrs(d: Draft): Span["attrs"] {
  return {
    "casepilot.writes": d.proposed_writes.map((w) => (w.kind === "update" ? `update:${Object.keys(w.fields).sort().join("+")}` : w.kind)),
    "casepilot.evidence": d.evidence.filter((e) => /^KB-\d+$/.test(e)),
    "casepilot.reply_chars": d.reply.length,
    "casepilot.reply_sha256": createHash("sha256").update(d.reply).digest("hex").slice(0, 16),
  };
}

/** Runs `fn` in a span and adds attributes computed from its result. */
async function spanned<T>(kind: Span["kind"], name: string, attrs: Span["attrs"], fn: () => Promise<T>, after: (r: T) => Span["attrs"]): Promise<T> {
  return inSpan(kind, name, attrs, async () => {
    const r = await fn();
    annotate(after(r));
    return r;
  });
}

/** Wraps one model so each of its calls is a "chat" span; tokens land on it through recordUsage. */
export function traceModel(model: CaseModel, modelId: string): CaseModel {
  const attrs = (step: string): Span["attrs"] => ({ "gen_ai.operation.name": "chat", "gen_ai.request.model": modelId, "casepilot.step": step });
  const wrapped: CaseModel = {
    name: model.name,
    triage: (ctx) => spanned("model", `chat ${modelId}`, attrs("triage"), () => model.triage(ctx), triageAttrs),
    draft: (ctx, t) => spanned("model", `chat ${modelId}`, attrs("draft"), () => model.draft(ctx, t), draftAttrs),
    usage: () => model.usage(),
  };
  const revise = model.revise?.bind(model);
  if (revise) wrapped.revise = (ctx, t, d) => spanned("model", `chat ${modelId}`, attrs("revise"), () => revise(ctx, t, d), draftAttrs);
  return wrapped;
}

/** Wraps the model the agent calls, so each agent step is a "step" span holding the model calls under it. */
export function traceSteps(model: CaseModel, fingerprints: { triage: string; draft: string } | null): CaseModel {
  const fp = (step: "triage" | "draft"): Span["attrs"] => ({ "casepilot.step_fingerprint": fingerprints?.[step] ?? null });
  const wrapped: CaseModel = {
    name: model.name,
    triage: (ctx) => spanned("step", "triage", fp("triage"), () => model.triage(ctx), triageAttrs),
    draft: (ctx, t) => spanned("step", "draft", fp("draft"), () => model.draft(ctx, t), draftAttrs),
    usage: () => model.usage(),
  };
  const revise = model.revise?.bind(model);
  if (revise) wrapped.revise = (ctx, t, d) => spanned("step", "revise", fp("draft"), () => revise(ctx, t, d), draftAttrs);
  return wrapped;
}

const READS = new Set(["getCaseByNumber", "getCaseById", "listOpenCases", "listCasesForAccount", "getAccount", "getContact", "searchKnowledge"]);
const WRITES = new Set(["addCaseComment", "updateCase", "closeCase"]);
/** A Salesforce record id (15 or 18 characters) or a case number; anything else may be customer text and is left out. */
const isId = (v: unknown): v is string => typeof v === "string" && /^(?:[A-Za-z0-9]{15}|[A-Za-z0-9]{18}|\d{8})$/.test(v);

/** Ids in a read's result: one record's Id, or each listed record's article number, case number or Id. */
export function resultAttrs(r: unknown): Span["attrs"] {
  if (r === null || r === undefined) return { "casepilot.found": false };
  const idOf = (x: unknown): string | undefined => {
    if (!x || typeof x !== "object") return undefined;
    const o = x as { ArticleNumber?: unknown; CaseNumber?: unknown; Id?: unknown };
    for (const v of [o.ArticleNumber, o.CaseNumber, o.Id]) if (typeof v === "string") return v;
    return undefined;
  };
  if (Array.isArray(r)) return { "casepilot.count": r.length, "casepilot.result_ids": r.map(idOf).filter((x): x is string => x !== undefined) };
  const id = idOf(r);
  return id ? { "casepilot.found": true, "casepilot.result_ids": [id] } : {};
}

/** Wraps a Salesforce client so every read and write is an "execute_tool" span carrying ids only. */
export function traceSalesforce<T extends SalesforceClient>(sf: T): T {
  return new Proxy(sf, {
    get(target, prop, receiver) {
      const v: unknown = Reflect.get(target, prop, receiver);
      if (typeof v !== "function" || typeof prop !== "string" || !(READS.has(prop) || WRITES.has(prop))) return v;
      const fn = v as (...a: unknown[]) => Promise<unknown>;
      return (...args: unknown[]) =>
        spanned(
          "tool",
          `execute_tool ${prop}`,
          { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": prop, "casepilot.write": WRITES.has(prop), "casepilot.ids": args.filter(isId) },
          () => fn.apply(target, args),
          WRITES.has(prop) ? () => ({}) : resultAttrs,
        );
    },
  });
}

/** Wraps the proposal store so every policy check is a "policy" span: what kind of write was asked, and which rules refused it. */
export function traceStore(store: ProposalStore): ProposalStore {
  return new Proxy(store, {
    get(target, prop, receiver) {
      const v: unknown = Reflect.get(target, prop, receiver);
      if (typeof v !== "function") return v;
      const fn = (v as (...a: unknown[]) => unknown).bind(target);
      if (prop !== "check" && prop !== "propose") return fn;
      return (req: WriteRequest, ...rest: unknown[]) =>
        spanned(
          "policy",
          `policy ${prop}`,
          { "casepilot.write_kind": req.kind, "casepilot.fields": req.kind === "update" ? Object.keys(req.fields).sort() : [] },
          () => fn(req, ...rest) as Promise<PolicyViolation[] | { proposal?: { id: string }; violations: PolicyViolation[] }>,
          (r) => {
            const violations = Array.isArray(r) ? r : r.violations;
            return {
              "casepilot.refused_rules": violations.map((x) => x.rule),
              "casepilot.allowed": violations.length === 0,
              ...(!Array.isArray(r) && r.proposal ? { "casepilot.proposal_id": r.proposal.id } : {}),
            };
          },
        );
    },
  });
}

/** A short hash of a request's method, path and query, which can hold search text and so is never stored as is. */
export function requestKey(method: string, pathAndQuery: string): string {
  return createHash("sha256").update(`${method.toUpperCase()} ${pathAndQuery}`).digest("hex").slice(0, 16);
}

/**
 * A fetch that records each request as an "http" span, for checking against the server's own log.
 * It keeps the method, the path without its query, the status, and a hash of the full request line.
 */
export function tracingFetch(base: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const u = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    return spanned("http", `${method} ${u.pathname}`, { "http.request.method": method, "url.path": u.pathname, "casepilot.request_key": requestKey(method, u.pathname + u.search) }, () => base(input, init), (res) => ({ "http.response.status_code": res.status }));
  };
}

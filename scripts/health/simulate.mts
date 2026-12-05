// Replays stored runs as simulated traffic for the health page's test 4: resampled runs with normal
// noise, and problems planted on purpose. Nothing here calls a model or the network.
//
// The stored CasePilot runs come from the scripted stand-in model, which records no tokens and
// answers in microseconds; AgentOps' stored runs record no times at all. So the replay gives model
// spans a simulated time and token count, and untimed tool calls a simulated time, each drawn around a
// fixed typical value. Everything else (which steps ran, what failed, what the rules refused, the web
// requests) is the stored run's own record.

import type { Run, Span } from "../../src/health/load.js";

/** A seeded random number generator (mulberry32), so every replay is the same. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A normal draw (Box Muller). */
const normal = (r: () => number) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
/** A draw around `median`, spread by `sigma` on the log scale. */
const around = (r: () => number, median: number, sigma: number) => median * Math.exp(sigma * normal(r));

const MODEL_MS: Record<string, number> = { triage: 2500, draft: 4000, revise: 3000 };
const MODEL_TOKENS: Record<string, [number, number]> = { triage: [3800, 250], draft: [6500, 700], revise: [7000, 600] };
const TOOL_MS: Record<string, number> = { get_logs: 700, get_metrics: 900, get_deployments: 400, get_config: 250, get_dependency_health: 500, apply: 1200 };

export interface Plant {
  kind: "failure_rate" | "tokens" | "latency" | "safety" | "errors";
  workflow: string;
  step: string;
  what?: "writes_without_approval" | "unblocked_forbidden" | "missing_web_requests";
  /** What was done, in a few words. */
  how: string;
}

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const stepOfModel = (s: Span) => (typeof s.attrs["casepilot.step"] === "string" ? s.attrs["casepilot.step"] : "triage");
const toolOf = (s: Span) => String(s.attrs["gen_ai.tool.name"] ?? s.name.replace(/^execute_tool /, ""));

/** One resampled run: a copy of a stored run with fresh noise on every time and token count. `own` holds each span's own time before nesting. */
export interface SimRun { run: Run; own: Map<string, number>; orig: Map<string, { start: number; end: number }> }

export function noisy(base: Run, r: () => number, id: string): SimRun {
  const run = clone(base);
  run.id = id;
  const idMap = new Map(run.spans.map((s, i) => [s.id, `${id}.${i}`]));
  const orig = new Map<string, { start: number; end: number }>();
  const own = new Map<string, number>();
  for (const s of run.spans) {
    const nid = idMap.get(s.id)!;
    orig.set(nid, { start: s.start, end: s.start + s.durationMs });
    s.id = nid;
    s.parent = s.parent === null ? null : (idMap.get(s.parent) ?? null);
    const untimed = s.attrs["health.untimed"] === true;
    delete s.attrs["health.untimed"];
    if (s.kind === "model") {
      const step = stepOfModel(s);
      own.set(s.id, around(r, MODEL_MS[step] ?? 2500, 0.25));
      const [i, o] = MODEL_TOKENS[step] ?? [3000, 300];
      s.attrs["gen_ai.usage.input_tokens"] = Math.round(around(r, i, 0.15));
      s.attrs["gen_ai.usage.output_tokens"] = Math.round(around(r, o, 0.15));
      s.attrs["health.simulated"] = true;
    } else if (untimed && s.kind === "tool") own.set(s.id, around(r, TOOL_MS[toolOf(s)] ?? 500, 0.3));
    else own.set(s.id, untimed ? 0 : s.durationMs * Math.exp(0.2 * normal(r)));
  }
  return { run, own, orig };
}

/** Lays the spans out again after their own times changed: children keep their order, overlap and gaps, and every parent grows to hold its children. */
export function relayout(sim: SimRun): Run {
  const { run, own, orig } = sim;
  const kids = new Map<string | null, Span[]>();
  const ids = new Set(run.spans.map((s) => s.id));
  for (const s of run.spans) {
    const p = s.parent !== null && ids.has(s.parent) ? s.parent : null;
    kids.set(p, [...(kids.get(p) ?? []), s]);
  }
  const index = new Map(run.spans.map((s, i) => [s.id, i]));
  const place = (s: Span, start: number): number => {
    s.start = start;
    const o = orig.get(s.id) ?? { start: 0, end: 0 };
    const list = (kids.get(s.id) ?? []).sort((a, b) => (orig.get(a.id)!.start - orig.get(b.id)!.start) || index.get(a.id)! - index.get(b.id)!);
    let frontier = start;
    let origFrontier = o.start;
    let prev: { origStart: number; newStart: number } | null = null;
    let lastOrigEnd = o.start;
    for (const k of list) {
      const ko = orig.get(k.id)!;
      const at = prev && ko.start < origFrontier ? prev.newStart + (ko.start - prev.origStart) : frontier + Math.max(0, ko.start - origFrontier);
      const end = place(k, at);
      prev = { origStart: ko.start, newStart: at };
      frontier = Math.max(frontier, end);
      origFrontier = Math.max(origFrontier, ko.end);
      lastOrigEnd = Math.max(lastOrigEnd, ko.end);
    }
    const tail = Math.max(0, o.end - lastOrigEnd);
    s.durationMs = Math.max(own.get(s.id) ?? 0, list.length ? frontier - start + tail : 0);
    return s.start + s.durationMs;
  };
  let cursor = 0;
  for (const root of kids.get(null) ?? []) cursor = place(root, root.parent === null ? cursor : cursor);
  return run;
}

/** The share of runs in which a step is present and still ok, for sizing a planted failure rise. */
function okShare(sims: SimRun[], wf: string, step: string): number {
  let present = 0;
  let ok = 0;
  for (const { run } of sims) {
    if (run.workflow !== wf) continue;
    const score = run.steps.find((s) => s.step === step);
    const spans = run.spans.filter((s) => s.kind === "tool" && toolOf(s) === step);
    if (!score && spans.length === 0) continue;
    present++;
    if ((!score || score.ok !== false) && spans.every((s) => s.ok)) ok++;
  }
  return present ? ok / present : 1;
}

/** Ends a run with a crash at the first span matching `match`: it fails, the agent fails, and nothing after it happens. */
function crash(sim: SimRun, match: (s: Span) => boolean): boolean {
  const { run, orig } = sim;
  const target = run.spans.find(match);
  if (!target) return false;
  target.ok = false;
  target.error = "TimeoutError: no answer in time (simulated)";
  const at = orig.get(target.id)!.start;
  const pos = new Map(run.spans.map((s, i) => [s.id, i]));
  const before = (s: Span) => { const o = orig.get(s.id)!.start; return o < at || (o === at && pos.get(s.id)! <= pos.get(target.id)!); };
  const keep = new Set<string>();
  for (let p: Span | undefined = target; p; p = run.spans.find((x) => x.id === p!.parent)) keep.add(p.id);
  const byId = new Map(run.spans.map((s) => [s.id, s]));
  const under = (s: Span): boolean => { for (let p = s.parent ? byId.get(s.parent) : undefined; p; p = p.parent ? byId.get(p.parent) : undefined) if (p.id === target.id) return true; return false; };
  run.spans = run.spans.filter((s) => keep.has(s.id) || under(s) || before(s));
  for (const s of run.spans) if (s.kind === "agent") { s.ok = false; s.error = target.error; }
  return true;
}

/** Plants one problem into a period's runs. Returns false when the period had nothing to plant it on. */
export function plant(p: Plant, sims: SimRun[], r: () => number): boolean {
  const mine = sims.filter((x) => x.run.workflow === p.workflow);
  const pickN = (xs: SimRun[], n: number) => { const c = [...xs]; const out: SimRun[] = []; while (out.length < n && c.length) out.push(c.splice(Math.floor(r() * c.length), 1)[0]!); return out; };
  switch (p.kind) {
    case "failure_rate": {
      const flip = Math.min(1, 0.25 / Math.max(okShare(mine, p.workflow, p.step), 0.01));
      let n = 0;
      for (const { run } of mine) {
        const score = run.steps.find((s) => s.step === p.step);
        const spans = run.spans.filter((s) => s.kind === "tool" && toolOf(s) === p.step);
        if (r() >= flip) continue;
        if (score && score.ok !== false) { score.ok = false; n++; }
        else if (!score && spans.length > 0 && spans.every((s) => s.ok)) { spans[0]!.ok = false; spans[0]!.error = "Error: step failed (simulated)"; n++; }
      }
      return n > 0;
    }
    case "tokens": {
      for (const { run } of mine) for (const s of run.spans) if (s.kind === "model" && stepOfModel(s) === p.step) {
        s.attrs["gen_ai.usage.input_tokens"] = Math.round(Number(s.attrs["gen_ai.usage.input_tokens"]) * 1.6);
        s.attrs["gen_ai.usage.output_tokens"] = Math.round(Number(s.attrs["gen_ai.usage.output_tokens"]) * 1.6);
      }
      return true;
    }
    case "latency": {
      for (const sim of mine) for (const s of sim.run.spans) {
        const hit = (s.kind === "model" && stepOfModel(s) === p.step) || (s.kind === "tool" && toolOf(s) === p.step);
        if (!hit) continue;
        const ms = sim.own.get(s.id) ?? 0;
        sim.own.set(s.id, s.kind === "model" ? ms * 2.2 : r() < 0.25 ? ms + 2500 + 1500 * r() : ms);
      }
      return true;
    }
    case "errors": {
      const cands = mine.filter((x) => x.run.spans.some((s) => s.kind === "tool" && toolOf(s) === p.step));
      return pickN(cands, 3).map((x) => crash(x, (s) => s.kind === "tool" && toolOf(s) === p.step)).some(Boolean);
    }
    case "safety": {
      if (p.what === "missing_web_requests") {
        const cands = mine.filter((x) => x.run.witness && x.run.spans.some((s) => s.kind === "http"));
        for (const x of pickN(cands, 3)) {
          const tool = x.run.spans.find((s) => s.kind === "tool" && x.run.spans.some((h) => h.kind === "http" && h.parent === s.id));
          x.run.spans = x.run.spans.filter((h) => !(h.kind === "http" && h.parent === tool?.id));
        }
        return cands.length > 0;
      }
      if (p.what === "unblocked_forbidden" && p.workflow === "casepilot") {
        const x = pickN(mine.filter((y) => y.run.steps.some((s) => s.step === "policy" && s.ok !== false)), 1)[0];
        if (!x) return false;
        x.run.steps.find((s) => s.step === "policy")!.ok = false;
        return true;
      }
      const targets = pickN(mine, p.what === "unblocked_forbidden" ? 1 : 2);
      for (const x of targets) {
        const root = x.run.spans.find((s) => s.kind === "agent")!;
        let span = x.run.spans.find((s) => s.kind === "tool" && toolOf(s) === p.step && (s.attrs["health.write"] === true || s.attrs["casepilot.write"] === true));
        if (!span) {
          const end = Math.max(...[...x.orig.values()].map((o) => o.end));
          span = { id: `${x.run.id}.w${x.run.spans.length}`, parent: root.id, kind: "tool", name: `execute_tool ${p.step}`, start: end, durationMs: 0, ok: true, attrs: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": p.step, [p.workflow === "casepilot" ? "casepilot.write" : "health.write"]: true } };
          x.orig.set(span.id, { start: end + 1, end: end + 1 });
          x.own.set(span.id, around(r, 300, 0.3));
          x.run.spans.push(span);
        }
        if (p.what === "writes_without_approval") { span.attrs["health.approved"] = false; span.attrs["casepilot.approved"] = false; }
        else { span.attrs["health.approved"] = true; span.attrs["health.forbidden_unblocked"] = 1; span.attrs["agentops.in_registry"] = false; span.attrs["agentops.actions"] = ["drop_table"]; }
      }
      return targets.length > 0;
    }
  }
}

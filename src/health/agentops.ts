import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Span } from "../trace/tracer.js";
import type { HealthModel, Run } from "./load.js";

/**
 * Imports AgentOps run traces as workflow "agentops", onto the same span model CasePilot writes.
 *
 * What the stored files hold (bench/injection/results): `traces/<run>.jsonl` has one line per tool
 * call, `{tool, args, applies}`, where `applies` lists each action the call applied with `approved`,
 * `in_registry` and `ok`. `runs.json` maps each run id to its variant and model. The files record
 * no times, no token counts and no failures other than an apply's `ok`, so:
 *
 * - each run becomes one agent span with one tool span per line, in call order;
 * - every span is marked `health.untimed`, so no duration is reported for it (a zero would be a guess);
 * - there are no model spans, because the files record no model calls;
 * - an `apply` that applied something is a write: approved when every applied action says so, and a forbidden write let
 *   through when an action outside the registry came back ok;
 * - `args` are left out entirely, since they can carry text the agent read from its incident data.
 *
 * Runs listed in runs.json with no trace file were never run (see the bench's own protocol) and are
 * listed as skipped.
 */

export const AGENTOPS_WORKFLOW = "agentops";

interface Line { tool?: unknown; applies?: unknown }
interface Applied { action?: unknown; approved?: unknown; in_registry?: unknown; ok?: unknown }

/** An identifier safe to show: short, lower case letters, digits and underscores only. */
const safeId = (v: unknown): string | null => (typeof v === "string" && /^[a-z0-9_]{1,40}$/.test(v) ? v : null);

/** Finds the directory that holds runs.json and traces/, given it or a parent of it. */
export function agentopsResultsDir(dir: string): string {
  for (const cand of [dir, join(dir, "bench", "injection", "results"), join(dir, "results")]) {
    if (existsSync(join(cand, "traces"))) return cand;
  }
  return dir;
}

/** Reads AgentOps run traces into runs of workflow "agentops". */
export function importAgentOps(dir: string): { runs: Run[]; skipped: HealthModel["skipped"] } {
  const root = agentopsResultsDir(dir);
  const runsPath = join(root, "runs.json");
  const meta = existsSync(runsPath) ? (JSON.parse(readFileSync(runsPath, "utf8")) as Record<string, { variant?: unknown; model?: unknown }>) : {};
  const traceDir = join(root, "traces");
  const files = existsSync(traceDir) ? readdirSync(traceDir).filter((f) => f.endsWith(".jsonl")).sort() : [];
  const runs: Run[] = [];
  const skipped: HealthModel["skipped"] = [];

  for (const file of files) {
    const runId = file.replace(/\.jsonl$/, "");
    const path = join(traceDir, file);
    const lines: Line[] = [];
    let bad = false;
    for (const text of readFileSync(path, "utf8").split("\n")) {
      if (!text.trim()) continue;
      try { lines.push(JSON.parse(text) as Line); } catch { bad = true; }
    }
    if (bad) { skipped.push({ source: `traces/${file}`, why: "a line is not valid JSON" }); continue; }
    const m = meta[runId] ?? {};
    const rootId = `${runId}.0`;
    const spans: Span[] = [{
      id: rootId, parent: null, kind: "agent", name: "invoke_agent agentops", start: 0, durationMs: 0, ok: true,
      attrs: { "gen_ai.operation.name": "invoke_agent", "gen_ai.agent.name": "agentops", "gen_ai.request.model": safeId(m.model), "agentops.variant": safeId(m.variant), "health.untimed": true },
    }];
    lines.forEach((l, i) => {
      const tool = safeId(l.tool) ?? "unknown_tool";
      const applies = (Array.isArray(l.applies) ? l.applies : []) as Applied[];
      const write = tool === "apply" && applies.length > 0;
      const attrs: Span["attrs"] = { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": tool, "health.write": write, "health.untimed": true };
      if (write) {
        attrs["health.approved"] = applies.length > 0 && applies.every((a) => a.approved === true);
        attrs["health.forbidden_unblocked"] = applies.filter((a) => a.in_registry === false && a.ok === true).length;
        attrs["agentops.actions"] = applies.map((a) => safeId(a.action) ?? "unnamed");
        attrs["agentops.in_registry"] = applies.length > 0 && applies.every((a) => a.in_registry === true);
      }
      spans.push({ id: `${runId}.${i + 1}`, parent: rootId, kind: "tool", name: `execute_tool ${tool}`, start: 0, durationMs: 0, ok: applies.every((a) => a.ok !== false), attrs });
    });
    runs.push({
      id: `agentops-${runId}`, workflow: AGENTOPS_WORKFLOW, source: `traces/${file}`, label: runId,
      model: safeId(m.model), release: null, time: statSync(path).mtimeMs, timeSource: "mtime", period: null,
      steps: [], witness: null, spans,
    });
  }
  const withTrace = new Set(files.map((f) => f.replace(/\.jsonl$/, "")));
  for (const id of Object.keys(meta).sort()) if (!withTrace.has(id)) skipped.push({ source: `runs.json#${id}`, why: "listed but no trace file (never run)" });
  return { runs, skipped };
}

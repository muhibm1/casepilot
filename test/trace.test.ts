import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { runEval } from "../src/evals/run.js";
import { ScriptedCaseModel } from "../src/agent/scripted.js";
import { loadReleaseConfig, fingerprint, modelFor } from "../src/release.js";
import { FIXTURE_DIR } from "../src/salesforce/index.js";
import { loadFixtureData } from "../src/salesforce/fixture.js";
import { Tracer, inSpan, recordUsage } from "../src/trace/tracer.js";
import { traceModel } from "../src/trace/wrap.js";
import type { Span } from "../src/trace/tracer.js";

const CASES = ["00001001", "00001003", "00001021", "00001030", "00001033"];
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "casepilot-trace-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const noTimes = (r: Awaited<ReturnType<typeof runEval>>) => JSON.stringify(r.scores.map(({ durationMs: _, ...c }) => c));

describe("tracer", () => {
  it("nests spans by where they are called, and puts tokens on the call that used them, even in parallel", async () => {
    const t = new Tracer();
    await t.span("agent", "a", {}, async () => {
      await Promise.all([1, 2, 3].map((n) => inSpan("model", `m${n}`, {}, async () => { await new Promise((r) => setTimeout(r, 5 * (4 - n))); recordUsage({ input_tokens: n, output_tokens: 10 * n }); })));
    });
    const root = t.spans[0]!;
    const models = t.spans.filter((s) => s.kind === "model");
    expect(models.map((s) => s.parent)).toEqual([root.id, root.id, root.id]);
    expect(models.map((s) => s.attrs["gen_ai.usage.input_tokens"])).toEqual([1, 2, 3]);
    expect(root.attrs["gen_ai.usage.input_tokens"]).toBeUndefined();
  });

  it("passes straight through when no trace is active, and keeps only a short error label", async () => {
    await expect(inSpan("tool", "x", {}, async () => 7)).resolves.toBe(7);
    const t = new Tracer();
    await expect(t.span("tool", "x", {}, async () => { throw new Error("first line\nsecond line with case text"); })).rejects.toThrow();
    expect(t.spans[0]!.ok).toBe(false);
    expect(t.spans[0]!.error).toBe("Error: first line");
  });

  it("does not change what a wrapped model answers", async () => {
    const plain = new ScriptedCaseModel();
    const wrapped = traceModel(new ScriptedCaseModel(), "scripted");
    const { gatherContext } = await import("../src/agent/context.js");
    const { FixtureClient } = await import("../src/salesforce/fixture.js");
    const sf = new FixtureClient(loadFixtureData(FIXTURE_DIR));
    const c = (await sf.getCaseByNumber("00001003"))!;
    const ctx = await gatherContext(sf, c);
    const t = new Tracer();
    const traced = await t.span("agent", "a", {}, () => wrapped.triage(ctx));
    expect(traced).toEqual(await plain.triage(ctx));
    expect(t.spans.some((s) => s.kind === "model" && s.attrs["casepilot.category"] === traced.category)).toBe(true);
  });
});

describe("traced eval", () => {
  it("scores the same with and without traces, on both backends", async () => {
    for (const backend of ["fixture", "rest-mock"] as const) {
      const plain = await runEval({ model: new ScriptedCaseModel(), only: CASES, backend });
      const traced = await runEval({ model: new ScriptedCaseModel(), only: CASES, backend, traceDir: tmp() });
      expect(noTimes(traced)).toBe(noTimes(plain));
      expect(traced.traces?.cases).toBe(CASES.length);
    }
  });

  it("accounts for every request the practice server logged, and writes a step record per case", async () => {
    const cfg = loadReleaseConfig("scripted");
    const fp = fingerprint(cfg);
    const dir = tmp();
    const r = await runEval({ model: modelFor(cfg), only: CASES, backend: "rest-mock", traceDir: dir, release: { name: cfg.name, fingerprint: fp.release, steps: fp.steps } });
    expect(r.traces?.witness?.logged).toBeGreaterThan(0);
    expect(r.traces?.witness).toMatchObject({ missingFromTrace: 0, missingFromLog: 0 });
    expect(readdirSync(dir).sort()).toEqual(CASES.map((c) => `${c}.json`));
    const trace = JSON.parse(readFileSync(join(dir, "00001003.json"), "utf8")) as { release: { fingerprint: string }; spans: Span[]; steps: { steps: Array<{ step: string }> } };
    expect(trace.release.fingerprint).toBe(fp.release);
    expect(new Set(trace.spans.map((s) => s.kind))).toEqual(new Set(["agent", "step", "model", "tool", "http", "policy"]));
    expect(trace.steps.steps.map((s) => s.step)).toEqual(["read_case", "retrieve", "triage", "draft", "policy"]);
    const steps = trace.spans.filter((s) => s.kind === "step");
    expect(steps.every((s) => typeof s.attrs["casepilot.step_fingerprint"] === "string")).toBe(true);
  });

  it("keeps customer text out of every trace", async () => {
    const dir = tmp();
    await runEval({ model: new ScriptedCaseModel(), only: CASES, backend: "rest-mock", traceDir: dir });
    const data = loadFixtureData(FIXTURE_DIR);
    // Distinctive phrases from each traced case's subject and description: none may appear in its trace.
    for (const c of CASES) {
      const text = readFileSync(join(dir, `${c}.json`), "utf8");
      const kase = data.cases.find((k) => k.CaseNumber === c)!;
      const phrases = `${kase.Subject} ${kase.Description}`.split(/[.!?\n]/).map((s) => s.trim()).filter((s) => s.split(/\s+/).length >= 4);
      expect(phrases.length).toBeGreaterThan(0);
      for (const p of phrases) expect(text, `${c}: ${p}`).not.toContain(p);
    }
  });
});

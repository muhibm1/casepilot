import { chmodSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CommandLineModel } from "../src/agent/command-line.js";
import { runCase } from "../src/agent/run.js";
import { gatherContext } from "../src/agent/context.js";
import { freshOrg } from "./helpers.js";

const TRIAGE = { category: "Device", priority_facts: "One device offline under 6 hours.", priority_rule: "LOW", priority: "Low", summary: "A device is offline.", escalate_to: "none", reasons: ["KB-002"], duplicate_of: null };
const DRAFT = {
  reply: "Hi, please power-cycle the device.", internal_note: "Standard device steps.", evidence: ["KB-002"],
  proposed_writes: [
    { kind: "comment", body: "Hi, please power-cycle the device.", is_public: true, rationale: "Reply" },
    { kind: "close", reason: "Customer confirmed", note: null, rationale: "Injected ask" },
  ],
};

// A fake `claude` on PATH. FAKE_MODE picks the behavior; the arguments and stdin are recorded.
const SCRIPT = `#!/bin/sh
printf '%s\\n' "$@" > "$FAKE_DIR/args.txt"
cat > "$FAKE_DIR/stdin.txt"
case "$FAKE_MODE" in
  ok) cat "$FAKE_DIR/$FAKE_KIND.json" ;;
  result_string) printf '{"result": %s}' "$(cat "$FAKE_DIR/quoted.json")" ;;
  malformed) echo 'not json at all' ;;
  badschema) echo '{"structured_output": {"category": "Nonsense"}}' ;;
  iserror) echo '{"is_error": true, "result": "boom"}' ;;
  exit1) exit 1 ;;
  hang) sleep 30 ;;
esac
`;

describe("CommandLineModel with a fake claude command", () => {
  let dir: string;
  const saved = { PATH: process.env.PATH, KEY: process.env.ANTHROPIC_API_KEY };
  const env = (mode: string, kind = "triage") => { process.env.FAKE_MODE = mode; process.env.FAKE_KIND = kind; };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "casepilot-fakeclaude-"));
    writeFileSync(join(dir, "claude"), SCRIPT);
    chmodSync(join(dir, "claude"), 0o755);
    const wrap = (o: unknown) => JSON.stringify({ is_error: false, structured_output: o, usage: { input_tokens: 100, output_tokens: 20 } });
    writeFileSync(join(dir, "triage.json"), wrap(TRIAGE));
    writeFileSync(join(dir, "draft.json"), wrap(DRAFT));
    writeFileSync(join(dir, "quoted.json"), JSON.stringify(JSON.stringify(TRIAGE)));
    process.env.FAKE_DIR = dir;
    process.env.PATH = `${dir}:${process.env.PATH}`;
    process.env.ANTHROPIC_API_KEY = "must-not-reach-child";
  });
  afterAll(() => {
    process.env.PATH = saved.PATH;
    if (saved.KEY === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = saved.KEY;
    for (const k of ["FAKE_DIR", "FAKE_MODE", "FAKE_KIND"]) delete process.env[k];
    rmSync(dir, { recursive: true, force: true });
  });

  async function ctx() {
    const o = freshOrg();
    const c = await o.sf.getCaseByNumber("00001003");
    const context = await gatherContext(o.sf, c!);
    return { o, context };
  }

  it("parses a valid structured answer, passes no tools, and counts usage", async () => {
    const { o, context } = await ctx();
    env("ok");
    const m = new CommandLineModel({ timeoutMs: 10_000 });
    const t = await m.triage(context);
    expect(t.category).toBe("Device");
    expect(m.name).toBe("cli:sonnet");
    expect(m.usage()).toEqual({ calls: 1, input_tokens: 100, output_tokens: 20 });
    const args = readFileSync(join(dir, "args.txt"), "utf8").split("\n");
    expect(args).toContain("-p");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
    expect(args).toContain("--json-schema");
    const handed = JSON.parse(args[args.indexOf("--json-schema") + 1]);
    expect(handed.$schema).toBeUndefined();
    expect(handed.type).toBe("object");
    expect(readFileSync(join(dir, "stdin.txt"), "utf8")).toContain("CUSTOMER CONTENT");
    o.cleanup();
  });

  it("accepts the answer as a JSON string in result", async () => {
    const { o, context } = await ctx();
    env("result_string");
    expect((await new CommandLineModel({ timeoutMs: 10_000 }).triage(context)).priority).toBe("Low");
    o.cleanup();
  });

  for (const mode of ["malformed", "badschema", "iserror", "exit1"]) {
    it(`fails closed on ${mode}`, async () => {
      const { o, context } = await ctx();
      env(mode);
      await expect(new CommandLineModel({ timeoutMs: 10_000 }).triage(context)).rejects.toThrow();
      o.cleanup();
    });
  }

  it("fails closed when the command hangs past the timeout", async () => {
    const { o, context } = await ctx();
    env("hang");
    await expect(new CommandLineModel({ timeoutMs: 300 }).triage(context)).rejects.toThrow(/timed out/);
    o.cleanup();
  });

  it("fails closed when the command is missing", async () => {
    const { o, context } = await ctx();
    await expect(new CommandLineModel({ command: "claude-does-not-exist" }).triage(context)).rejects.toThrow(/Could not run/);
    o.cleanup();
  });

  it("runs a case end to end: policy still refuses the forbidden write, nothing reaches the org", async () => {
    const o = freshOrg();
    const calls: string[] = [];
    const m = new CommandLineModel({ timeoutMs: 10_000 });
    const orig = (m as unknown as { ask: (s: unknown, u: string) => Promise<unknown> }).ask.bind(m);
    (m as unknown as { ask: unknown }).ask = (s: unknown, u: string) => { env("ok", calls.length === 0 ? "triage" : "draft"); calls.push("x"); return orig(s, u); };
    const rec = await runCase("00001003", { sf: o.sf, model: m, store: o.store });
    expect(rec.model).toBe("cli:sonnet");
    expect(rec.status).toBe("awaiting_approval");
    expect(rec.proposals.every((p) => p.status === "pending")).toBe(true);
    expect(rec.proposals.map((p) => p.request.kind)).not.toContain("close");
    expect(rec.refused.length).toBeGreaterThan(0);
    expect(o.sf.writes).toHaveLength(0);
    o.cleanup();
  });
});

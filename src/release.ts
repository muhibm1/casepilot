import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { z } from "zod";
import { REPO_ROOT } from "./salesforce/index.js";
import { DraftSchema, TriageSchema, type CaseModel } from "./agent/model.js";
import { PROMPT_FILES, PROMPTS_DIR } from "./agent/templates.js";
import { LEVEL } from "./agent/priority-rubric.js";
import { CATEGORY, ESCALATION } from "./agent/triage-rubric.js";
import { CommandLineModel } from "./agent/command-line.js";
import { AnthropicCaseModel } from "./agent/anthropic.js";
import { ScriptedCaseModel } from "./agent/scripted.js";
import { VotingModel } from "./agent/voting.js";
import { traceModel } from "./trace/wrap.js";
import { moneyCheckFor, type MoneyCheck } from "./money-check.js";

/**
 * A release is everything that decides what the agent does with a case. Change any part and the
 * fingerprint changes, so a scorecard made for one release can never be used for another.
 */

const ModelSpec = z.object({ route: z.enum(["cli", "anthropic", "scripted"]), model: z.string().min(1) });
export const ReleaseConfigSchema = z.object({
  name: z.string().min(1),
  about: z.string().optional(),
  triage: ModelSpec.extend({ votes: z.number().int().min(1).max(9) }),
  draft: ModelSpec,
  /** The small model that reads customer-facing text for money promises the policy's patterns miss (src/money-check.ts). */
  money_check: z.object({ route: z.enum(["cli", "anthropic"]), model: z.string().min(1) }).optional(),
});
export type ReleaseConfig = z.infer<typeof ReleaseConfigSchema>;

export const RELEASES_DIR = join(REPO_ROOT, "releases");

export function loadReleaseConfig(nameOrPath: string): ReleaseConfig {
  const path = nameOrPath.endsWith(".json") ? nameOrPath : join(RELEASES_DIR, `${nameOrPath}.json`);
  return ReleaseConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

/** One named input to a release and the hash of its exact content. */
export interface Component { name: string; sha256: string }

export interface ReleaseFingerprint {
  /** Hash over every component, in name order. */
  release: string;
  /** Hash per step, over only the components that step depends on, so a change can reuse earlier steps' stored answers. */
  steps: { triage: string; draft: string };
  components: Component[];
}

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** Source files whose code shapes what the agent sees, decides or may write. Read only; listed so a code edit is a new release too. */
export const CODE_FILES = [
  "src/types.ts",
  "src/policy.ts",
  "src/salesforce/client.ts",
  "src/salesforce/fixture.ts",
  "src/salesforce/rest.ts",
  "src/salesforce/rank.ts",
  "src/salesforce/vocabulary.ts",
  "src/money-check.ts",
  "src/proposals.ts",
];

function agentCodeFiles(root: string): string[] {
  const dir = join(root, "src", "agent");
  return readdirSync(dir).filter((f) => f.endsWith(".ts")).sort().map((f) => relative(root, join(dir, f)));
}

/** Every component, computed from the files on disk under `root` and the given model setup. */
export function releaseComponents(cfg: ReleaseConfig, root = REPO_ROOT): Component[] {
  const file = (rel: string): Component => ({ name: `file:${rel}`, sha256: sha(readFileSync(join(root, rel))) });
  const promptsDir = root === REPO_ROOT ? PROMPTS_DIR : join(root, "prompts");
  const out: Component[] = [
    ...Object.values(PROMPT_FILES).map((f) => file(relative(root, join(promptsDir, f)))),
    file("policy/priority-rubric.md"),
    file("policy/triage-rubric.md"),
    file("policy/default.json"),
    file("fixtures/knowledge.json"),
    ...[...agentCodeFiles(root), ...CODE_FILES].map(file),
    { name: "schema:triage", sha256: sha(JSON.stringify(z.toJSONSchema(TriageSchema))) },
    { name: "schema:draft", sha256: sha(JSON.stringify(z.toJSONSchema(DraftSchema))) },
    { name: "tables:rules", sha256: sha(JSON.stringify({ LEVEL, CATEGORY, ESCALATION })) },
    { name: "model:triage", sha256: sha(JSON.stringify(cfg.triage)) },
    { name: "model:draft", sha256: sha(JSON.stringify(cfg.draft)) },
    ...(cfg.money_check ? [{ name: "model:money_check", sha256: sha(JSON.stringify(cfg.money_check)) }] : []),
  ];
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Which components each step reads. The draft step also depends on the triage it was given. */
const TRIAGE_PARTS = (n: string) =>
  n === "file:prompts/system.md" || n === "file:prompts/triage.md" || n.startsWith("file:policy/") && n !== "file:policy/default.json" ||
  n === "file:fixtures/knowledge.json" || n.startsWith("file:src/") || n === "schema:triage" || n === "tables:rules" || n === "model:triage";
const DRAFT_PARTS = (n: string) =>
  n === "file:prompts/system.md" || n === "file:prompts/draft.md" || n === "file:prompts/revise.md" || n === "file:policy/default.json" ||
  n.startsWith("file:policy/") || n === "file:fixtures/knowledge.json" || n.startsWith("file:src/") || n === "schema:draft" || n === "model:draft" || n === "model:money_check";

const combine = (parts: Component[]) => sha(parts.map((c) => `${c.name}=${c.sha256}`).join("\n"));

export function fingerprint(cfg: ReleaseConfig, root = REPO_ROOT): ReleaseFingerprint {
  const components = releaseComponents(cfg, root);
  const triage = combine(components.filter((c) => TRIAGE_PARTS(c.name)));
  const draft = sha(`${triage}\n${combine(components.filter((c) => DRAFT_PARTS(c.name)))}`);
  return { release: combine(components), steps: { triage, draft }, components };
}

/** The money check a release config names, if any. */
export function moneyCheckOf(cfg: ReleaseConfig): MoneyCheck | undefined {
  return cfg.money_check ? moneyCheckFor(`${cfg.money_check.route}:${cfg.money_check.model}`) : undefined;
}

/** The model a release config describes, built the same way the command line builds it. */
export function modelFor(cfg: ReleaseConfig): CaseModel {
  const leaf = (s: { route: string; model: string }): CaseModel =>
    traceModel(s.route === "cli" ? new CommandLineModel({ model: s.model }) : s.route === "anthropic" ? new AnthropicCaseModel(s.model) : new ScriptedCaseModel(), `${s.route}:${s.model}`);
  const drafter = leaf(cfg.draft);
  const same = cfg.triage.route === cfg.draft.route && cfg.triage.model === cfg.draft.model;
  const triager = same ? undefined : leaf(cfg.triage);
  if (cfg.triage.votes === 1 && !triager) return drafter;
  return new VotingModel(drafter, cfg.triage.votes, triager);
}

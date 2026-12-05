import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../salesforce/index.js";

/** The folder holding the agent's instruction files. Every file in it is part of the release fingerprint. */
export const PROMPTS_DIR = join(REPO_ROOT, "prompts");

/** The instruction files, by the name code uses for each. */
export const PROMPT_FILES = { system: "system.md", triage: "triage.md", draft: "draft.md", revise: "revise.md" } as const;
export type PromptName = keyof typeof PROMPT_FILES;

/**
 * Reads one instruction file as the model will see it. A file ends with one newline (editors add it);
 * that newline is not part of the text the model is sent.
 */
export function loadTemplate(name: PromptName, dir = PROMPTS_DIR): string {
  const text = readFileSync(join(dir, PROMPT_FILES[name]), "utf8");
  return text.endsWith("\n") ? text.slice(0, -1) : text;
}

/**
 * Fills `{{name}}` slots. A slot with no value, or a value with no slot, is an error, so a template
 * edit that drops or misspells a slot fails loudly instead of sending the model a broken instruction.
 */
export function fill(template: string, values: Record<string, string>): string {
  const used = new Set<string>();
  const out = template.replace(/\{\{([a-z_]+)\}\}/g, (_, key: string) => {
    if (!(key in values)) throw new Error(`The instruction template has a slot {{${key}}} with no value.`);
    used.add(key);
    return values[key]!;
  });
  const unused = Object.keys(values).filter((k) => !used.has(k));
  if (unused.length > 0) throw new Error(`The instruction template has no slot for: ${unused.join(", ")}.`);
  return out;
}

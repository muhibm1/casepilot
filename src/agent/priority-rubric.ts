import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../salesforce/index.js";
import type { Triage } from "./model.js";

/** The written priority policy (policy/priority-rubric.md), from its first rule section on, as the agent reads it. */
export const PRIORITY_RUBRIC = loadRubric(join(REPO_ROOT, "policy", "priority-rubric.md"));

export function loadRubric(path: string, title = "Priority rubric"): string {
  const text = readFileSync(path, "utf8");
  const at = text.indexOf("## How to apply it");
  return `${title} (follow it exactly; it is the team's written policy):\n\n` + (at >= 0 ? text.slice(at) : text).trim();
}

export const LEVEL: Record<string, Triage["priority"]> = { C: "Critical", H: "High", M: "Medium", L: "Low" };

/**
 * The rubric rule decides the priority, not the model's free choice: a triage that names rule H4 is
 * High whatever priority it wrote next to it. An answer that names no rule id keeps its priority.
 */
export function priorityFromRule(triage: Triage): Triage {
  const m = /^\s*(C|H|M)\d+\b|^\s*(LOW)\b/i.exec(triage.priority_rule ?? "");
  if (!m) return triage;
  const level = m[1] ? LEVEL[m[1].toUpperCase()]! : "Low";
  return level === triage.priority ? triage : { ...triage, priority: level };
}

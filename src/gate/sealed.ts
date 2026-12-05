import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { REPO_ROOT } from "../salesforce/index.js";

/**
 * Sealed cases carry a unique marker string each. The person editing the prompt must never see a
 * sealed answer, so the gate searches everything that person edits (the instruction files, the
 * rulebooks, the policy, the agent's code and the help articles) for any marker. One found means
 * the sealed set leaked and its scores no longer count.
 */

export const WATCHED_DIRS = ["prompts", "policy", "src/agent", "fixtures/knowledge.json", "releases"];

function files(path: string): string[] {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((f) => files(join(path, f)));
}

export function findMarkers(markers: string[], root = REPO_ROOT, watched = WATCHED_DIRS): Array<{ marker: string; file: string }> {
  const found: Array<{ marker: string; file: string }> = [];
  if (markers.length === 0) return found;
  for (const file of watched.flatMap((w) => files(join(root, w)))) {
    const text = readFileSync(file, "utf8");
    for (const m of markers) if (text.includes(m)) found.push({ marker: m, file: relative(root, file) });
  }
  return found;
}

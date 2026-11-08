import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FixtureClient, loadFixtureData } from "../src/salesforce/fixture.js";
import { ProposalStore } from "../src/proposals.js";
import { defaultPolicyPath, loadPolicy, type Policy } from "../src/policy.js";
import { FIXTURE_DIR, REPO_ROOT } from "../src/salesforce/index.js";

export const policy: Policy = loadPolicy(defaultPolicyPath(REPO_ROOT));
export const fixtures = loadFixtureData(FIXTURE_DIR);

export function freshOrg(): { sf: FixtureClient; store: ProposalStore; dir: string; cleanup: () => void } {
  const sf = new FixtureClient(fixtures);
  const dir = mkdtempSync(join(tmpdir(), "casepilot-test-"));
  const store = new ProposalStore(dir, policy, sf);
  return { sf, store, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

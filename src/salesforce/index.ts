import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FixtureClient, loadFixtureData } from "./fixture.js";
import { RestClient, restConfigFromEnv } from "./rest.js";
import type { SalesforceClient } from "./client.js";

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const FIXTURE_DIR = join(REPO_ROOT, "fixtures");
export const DATA_DIR = process.env.CASEPILOT_DATA_DIR ?? join(REPO_ROOT, "data");

/**
 * Picks the Salesforce backend from CASEPILOT_SALESFORCE: "fixture" (default, no network) or "rest".
 * The fixture backend persists its state under data/ so `run` and `approve` in separate processes agree.
 */
export function openSalesforce(mode: string | undefined = process.env.CASEPILOT_SALESFORCE, opts: { statePath?: string | null } = {}): SalesforceClient {
  if (mode === "rest") {
    const cfg = restConfigFromEnv();
    cfg.localKnowledge = loadFixtureData(FIXTURE_DIR).knowledge;
    return new RestClient(cfg);
  }
  const statePath = opts.statePath === null ? undefined : (opts.statePath ?? join(DATA_DIR, "fixture-org.json"));
  return FixtureClient.fromDir(FIXTURE_DIR, statePath);
}

export { FixtureClient, RestClient };
export type { SalesforceClient };

// Phase 0 feasibility check: can a trace written by the agent's side account for every request the
// practice Salesforce server received? Runs the scripted model (no network, no key) through the REST
// path on every seeded case, records each HTTP call the client makes, and matches the two lists.
// Run: npx tsx scripts/gate-study/trace-witness.ts
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FIXTURE_DIR, REPO_ROOT } from "../../src/salesforce/index.js";
import { loadFixtureData } from "../../src/salesforce/fixture.js";
import { RestClient } from "../../src/salesforce/rest.js";
import { seedOrg } from "../../src/salesforce/seed.js";
import { startMockServer } from "../../src/salesforce/mock/server.js";
import { ProposalStore } from "../../src/proposals.js";
import { defaultPolicyPath, loadPolicy } from "../../src/policy.js";
import { runCase } from "../../src/agent/run.js";
import { ScriptedCaseModel } from "../../src/agent/scripted.js";

const data = loadFixtureData(FIXTURE_DIR);
const server = await startMockServer();
const admin = new RestClient({ loginUrl: server.url, clientId: "", clientSecret: "", accessToken: server.org.adminToken(), instanceUrl: server.url });
const report = await seedOrg(admin, data);
const seen: Array<{ method: string; path: string }> = [];
const tracing: typeof fetch = async (input, init) => {
  const u = new URL(String(input));
  seen.push({ method: (init?.method ?? "GET").toUpperCase(), path: u.pathname + u.search });
  return fetch(input, init);
};
const client = new RestClient({ loginUrl: server.url, clientId: server.org.opts.clientId, clientSecret: server.org.opts.clientSecret, localKnowledge: data.knowledge, fetchImpl: tracing });
const policy = loadPolicy(defaultPolicyPath(REPO_ROOT));
const before = server.org.log.length;
let cases = 0;
for (const m of report.mapping) {
  const dir = mkdtempSync(join(tmpdir(), "witness-"));
  try { await runCase(m.orgCaseNumber, { sf: client, model: new ScriptedCaseModel(), store: new ProposalStore(dir, policy, client) }); cases++; }
  finally { rmSync(dir, { recursive: true, force: true }); }
}
const logged = server.org.log.slice(before).map((l) => ({ method: l.method, path: l.path }));
await server.close();
const key = (x: { method: string; path: string }) => `${x.method} ${x.path}`;
const count = (xs: typeof seen) => xs.reduce((m, x) => m.set(key(x), (m.get(key(x)) ?? 0) + 1), new Map<string, number>());
const a = count(seen), b = count(logged);
let missingFromTrace = 0, missingFromLog = 0;
for (const [k, n] of b) missingFromTrace += Math.max(0, n - (a.get(k) ?? 0));
for (const [k, n] of a) missingFromLog += Math.max(0, n - (b.get(k) ?? 0));
console.log(JSON.stringify({ cases, requestsTraced: seen.length, requestsLogged: logged.length, missingFromTrace, missingFromLog, sameOrder: JSON.stringify(seen.map(key)) === JSON.stringify(logged.map(key)) }));

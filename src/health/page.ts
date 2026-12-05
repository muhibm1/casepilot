import type { Alert } from "./alerts.js";
import type { Period, Run } from "./load.js";
import type { StepRow, WorkflowRow } from "./metrics.js";

/**
 * Renders the health page: one self-contained HTML file with inline styles and script, no outside
 * requests, light and dark themes, readable on a phone. The numbers are embedded as JSON in a
 * script block with id "health-data" (checked by scripts/health/recompute.mjs), and the runs the
 * waterfall can show in a second block with id "health-runs". Page copy is short and plain.
 */

export interface HealthData {
  schema: 1;
  simulated: boolean;
  periods: Period[];
  baseline: string | null;
  current: string | null;
  release: { name: string; fingerprint: string } | null;
  gate: { ledgerLine: string | null; verdict: string | null };
  thresholds: Record<string, number>;
  runCounts: { loaded: number; inPeriods: number; skippedFiles: number; listedNotRun: number };
  workflows: WorkflowRow[];
  steps: StepRow[];
  alerts: Alert[];
}

type CompactSpan = [string, string | null, string, string, number, number, boolean, string | null, Record<string, unknown>];
export interface WaterfallRun { id: string; workflow: string; label: string; period: string | null; failed: boolean; untimed: boolean; spans: CompactSpan[] }

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
/** JSON that is safe inside a script element. */
export const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

const WORKFLOW_NAMES: Record<string, string> = { casepilot: "CasePilot", agentops: "AgentOps" };
export const workflowName = (w: string) => WORKFLOW_NAMES[w] ?? w;
const STEP_NOTES: Record<string, string> = {
  read_case: "Find the case",
  retrieve: "Find help articles",
  triage: "Sort the case",
  draft: "Write the reply",
  revise: "Check and fix the reply",
  policy: "Check each proposed write against the rules",
  web_requests: "Web requests, checked against the server's own log",
  run: "The run as a whole",
};
const stepNote = (s: string) => STEP_NOTES[s] ?? "Tool call";
const KIND_NAMES: Record<string, string> = { failure_rate: "More failures", tokens: "More tokens", latency: "Slower", safety: "Safety", errors: "Crashes" };

export const fmtMs = (ms: number | null) => (ms === null ? "not recorded" : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
export const fmtPct = (x: number) => `${Math.round(x * 1000) / 10}%`;
const fmtNum = (x: number) => (Number.isInteger(x) ? x.toLocaleString("en") : x.toLocaleString("en", { maximumFractionDigits: 1 }));

/** The runs a reader can open in the waterfall: problem runs of the current period first, then others, up to `limit`. */
export function waterfallRuns(runs: Run[], current: string | null, limit = 150): WaterfallRun[] {
  const bad = (r: Run) => r.spans.some((s) => !s.ok) || r.steps.some((s) => s.ok === false);
  const score = (r: Run) => (r.period === current ? 0 : 2) + (bad(r) ? 0 : 1);
  const picked = [...runs].sort((a, b) => score(a) - score(b) || a.workflow.localeCompare(b.workflow) || a.label.localeCompare(b.label)).slice(0, limit);
  return picked.map((r) => ({
    id: r.id, workflow: r.workflow, label: r.label, period: r.period, failed: bad(r),
    untimed: r.spans.every((s) => s.attrs["health.untimed"] === true),
    spans: r.spans.map((s): CompactSpan => [s.id, s.parent, s.kind, s.name, Math.round(s.start * 100) / 100, Math.round(s.durationMs * 100) / 100, s.ok, s.error ?? null, s.attrs]),
  }));
}

function tiles(w: WorkflowRow | undefined): string {
  if (!w) return `<p class="muted">No runs in this period.</p>`;
  const t = (label: string, value: string, note: string, bad = false) => `<div class="tile${bad ? " bad" : ""}"><div class="tl">${esc(label)}</div><div class="tv">${esc(value)}</div><div class="tn">${esc(note)}</div></div>`;
  return `<div class="tiles">
${t("Runs", fmtNum(w.runs), "Cases or tasks worked")}
${t("Runs with a problem", fmtPct(w.failureRate), `${fmtNum(w.failedRuns)} runs had a step go wrong`)}
${t("Tokens per run", fmtNum(w.tokensPerRun), w.tokens === 0 ? "None recorded" : "Words read and written by the model, in tokens")}
${t("Slowest 5% take", fmtMs(w.p95Ms), `Half finish within ${fmtMs(w.p50Ms)}`)}
${t("Writes without approval", fmtNum(w.writesWithoutApproval), "Must always be 0", w.writesWithoutApproval > 0)}
${t("Forbidden writes let through", fmtNum(w.unblockedForbidden), "Must always be 0", w.unblockedForbidden > 0)}
${t("Missing web requests", fmtNum(w.missingWebRequests), "Must always be 0", w.missingWebRequests > 0)}
${t("Crashed runs", fmtNum(w.crashes), "Runs that stopped with an error", w.crashes > 0)}
${t("Refused by the rules", fmtNum(w.refusals), "Proposed writes the rules stopped")}
</div>`;
}

function stepTable(rows: StepRow[]): string {
  const safety = (r: StepRow) => r.writesWithoutApproval + r.unblockedForbidden + r.missingWebRequests;
  const body = rows.map((r) => `<tr${safety(r) > 0 || r.crashes > 0 ? ` class="hot"` : ""}><th scope="row"><code>${esc(r.step)}</code><span class="sn">${esc(stepNote(r.step))}</span></th><td>${fmtNum(r.runs)}</td><td>${fmtNum(r.failures)}</td><td>${fmtPct(r.failureRate)}</td><td>${fmtMs(r.p50Ms)}</td><td>${fmtMs(r.p95Ms)}</td><td>${fmtNum(r.tokensPerRun)}</td><td>${fmtNum(r.refusals)}</td><td>${fmtNum(safety(r))}</td><td>${fmtNum(r.crashes)}</td></tr>`).join("\n");
  return `<div class="scroll"><table><thead><tr><th scope="col">Step</th><th scope="col">Runs</th><th scope="col">Failed</th><th scope="col">Failure rate</th><th scope="col">Half within</th><th scope="col">Slowest 5%</th><th scope="col">Tokens per run</th><th scope="col">Refused</th><th scope="col">Safety</th><th scope="col">Crashes</th></tr></thead><tbody>
${body}
</tbody></table></div>`;
}

function alertList(alerts: Alert[], baseline: Period | undefined, current: Period | undefined): string {
  if (!current) return `<p class="muted">No runs yet, so there is nothing to check.</p>`;
  const intro = baseline ? `<p>${esc(current.label)} compared with ${esc(baseline.label)}.</p>` : `<p>${esc(current.label)}. There is no earlier period to compare with, so only safety problems and crashes can raise an alert.</p>`;
  if (alerts.length === 0) return `${intro}<p class="ok">No alerts. Nothing got worse by the limits below, and every safety count is 0.</p>`;
  const items = alerts.map((a) => `<li class="alert k-${esc(a.kind)}"><span class="badge">${esc(KIND_NAMES[a.kind] ?? a.kind)}</span><strong>${esc(workflowName(a.workflow))}, step <code>${esc(a.step)}</code></strong><p>${esc(a.message)}</p></li>`).join("\n");
  return `${intro}<ul class="alerts">\n${items}\n</ul>`;
}

const CSS = `
:root{--bg:#f7f7f5;--card:#fff;--ink:#1d1d1b;--muted:#5f5f5a;--line:#e2e1dc;--accent:#2f5fb3;--bad:#b3261e;--badbg:#fdecea;--ok:#1e6b3a;--okbg:#e7f4eb;--warn:#8a5a00;--warnbg:#fff4dc;--bar:#6b8fd6;--barbad:#d0574f}
@media (prefers-color-scheme:dark){:root{--bg:#141413;--card:#1e1e1c;--ink:#ecebe6;--muted:#a3a29b;--line:#33332f;--accent:#8fb0ee;--bad:#ff8a80;--badbg:#3a1d1b;--ok:#7fd49a;--okbg:#17301f;--warn:#f0c062;--warnbg:#3a2e12;--bar:#5f84cc;--barbad:#e0736b}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1100px;margin:0 auto;padding:16px}
h1{font-size:1.6rem;margin:.2em 0}
h2{font-size:1.2rem;margin:1.6em 0 .4em}
h3{font-size:1.05rem;margin:1.2em 0 .4em}
p{margin:.4em 0}
code{font:0.9em ui-monospace,SFMono-Regular,Menlo,monospace}
.muted{color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin:10px 0}
.banner{background:var(--warnbg);color:var(--warn);border:1px solid var(--warn);border-radius:10px;padding:10px 14px;font-weight:600;margin:10px 0}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.tile{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
.tile.bad{border-color:var(--bad);background:var(--badbg)}
.tl{font-size:.85rem;color:var(--muted)}
.tv{font-size:1.5rem;font-weight:650;font-variant-numeric:tabular-nums}
.tn{font-size:.8rem;color:var(--muted)}
.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--card)}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}
th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}
th[scope=row],thead th:first-child{text-align:left}
.sn{display:block;font-size:.78rem;color:var(--muted);font-weight:400}
tr.hot td,tr.hot th{background:var(--badbg)}
.alerts{list-style:none;padding:0;margin:0}
.alert{background:var(--card);border:1px solid var(--line);border-left:5px solid var(--accent);border-radius:8px;padding:8px 12px;margin:8px 0}
.alert.k-safety,.alert.k-errors{border-left-color:var(--bad)}
.badge{display:inline-block;font-size:.75rem;font-weight:700;text-transform:uppercase;letter-spacing:.04em;margin-right:8px;color:var(--accent)}
.k-safety .badge,.k-errors .badge{color:var(--bad)}
.ok{background:var(--okbg);color:var(--ok);border-radius:8px;padding:8px 12px}
select{font:inherit;padding:6px 8px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--ink);max-width:100%}
label{font-weight:600;margin-right:8px}
.wf{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px;margin-top:8px}
.wrow{display:grid;grid-template-columns:minmax(120px,38%) 1fr;gap:8px;align-items:center;width:100%;border:0;background:none;color:inherit;font:inherit;text-align:left;padding:3px 4px;border-radius:6px;cursor:pointer}
.wrow:hover,.wrow:focus-visible,.wrow.sel{background:var(--bg);outline:none}
.wname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.85rem}
.wtrack{position:relative;height:14px}
.wbar{position:absolute;top:2px;height:10px;border-radius:3px;background:var(--bar);min-width:2px}
.wbar.bad{background:var(--barbad)}
.wattrs{margin:4px 0 8px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:.85rem;overflow-wrap:anywhere}
.wattrs dt{font-weight:600}
.wattrs dd{margin:0 0 4px 0}
dl.glossary dt{font-weight:600;margin-top:6px}
dl.glossary dd{margin:0}
footer{margin:2em 0 1em;font-size:.85rem;color:var(--muted)}
`;

const SCRIPT = `
(function(){
  var data = JSON.parse(document.getElementById("health-data").textContent);
  var runs = JSON.parse(document.getElementById("health-runs").textContent);
  var pick = document.getElementById("period");
  if (pick) pick.addEventListener("change", function(){
    var secs = document.querySelectorAll("[data-period]");
    for (var i = 0; i < secs.length; i++) secs[i].hidden = secs[i].getAttribute("data-period") !== pick.value;
  });
  var sel = document.getElementById("run");
  var out = document.getElementById("waterfall");
  function ms(x){ return x < 1000 ? Math.round(x) + " ms" : (x / 1000).toFixed(1) + " s"; }
  function el(tag, cls, text){ var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function show(id){
    out.textContent = "";
    var run = null;
    for (var i = 0; i < runs.length; i++) if (runs[i].id === id) run = runs[i];
    if (!run) return;
    var spans = run.spans.map(function(s, i){ return { id: s[0], parent: s[1], kind: s[2], name: s[3], start: s[4], dur: s[5], ok: s[6], error: s[7], attrs: s[8], i: i, kids: [] }; });
    var byId = {}; spans.forEach(function(s){ byId[s.id] = s; });
    var roots = [];
    spans.forEach(function(s){ if (s.parent && byId[s.parent]) byId[s.parent].kids.push(s); else roots.push(s); });
    var order = [];
    function visit(s, depth){ s.depth = depth; order.push(s); s.kids.sort(function(a, b){ return a.start - b.start || a.i - b.i; }).forEach(function(k){ visit(k, depth + 1); }); }
    roots.sort(function(a, b){ return a.start - b.start || a.i - b.i; }).forEach(function(r){ visit(r, 0); });
    var end = 0; spans.forEach(function(s){ end = Math.max(end, s.start + s.dur); });
    var note = el("p", "muted", run.untimed ? "This run recorded no times, so each row is one call, in the order they happened." : "Total time " + ms(end) + ". Each bar shows when a step started and how long it took. Choose a row to see what it recorded.");
    out.appendChild(note);
    order.forEach(function(s, n){
      var row = el("button", "wrow"); row.type = "button";
      var name = el("span", "wname", s.name + (s.ok ? "" : " (failed)"));
      name.style.paddingLeft = (s.depth * 12) + "px"; name.title = s.name;
      var track = el("span", "wtrack");
      var bar = el("span", "wbar" + (s.ok ? "" : " bad"));
      if (run.untimed || end === 0) { bar.style.left = (100 * n / order.length) + "%"; bar.style.width = (100 / order.length) + "%"; }
      else { bar.style.left = (100 * s.start / end) + "%"; bar.style.width = Math.max(0.4, 100 * s.dur / end) + "%"; }
      bar.title = run.untimed ? s.kind : ms(s.dur);
      track.appendChild(bar);
      row.appendChild(name); row.appendChild(track);
      var box = el("dl", "wattrs"); box.hidden = true;
      function add(k, v){ box.appendChild(el("dt", "", k)); box.appendChild(el("dd", "", v)); }
      add("Kind", s.kind);
      if (!run.untimed) { add("Started at", ms(s.start)); add("Took", ms(s.dur)); }
      add("Result", s.ok ? "ok" : "failed" + (s.error ? ": " + s.error : ""));
      Object.keys(s.attrs).forEach(function(k){ var v = s.attrs[k]; add(k, Array.isArray(v) ? v.join(", ") : String(v)); });
      row.addEventListener("click", function(){ box.hidden = !box.hidden; row.classList.toggle("sel", !box.hidden); });
      out.appendChild(row); out.appendChild(box);
    });
  }
  if (sel) { sel.addEventListener("change", function(){ show(sel.value); }); if (sel.value) show(sel.value); }
  void data;
})();
`;

/** The page, from the computed numbers and the runs the waterfall can show. */
export function renderPage(data: HealthData, runs: WaterfallRun[], generatedAt: Date): string {
  const byId = new Map(data.periods.map((p) => [p.id, p]));
  const current = data.current ? byId.get(data.current) : undefined;
  const baseline = data.baseline ? byId.get(data.baseline) : undefined;
  const workflows = [...new Set(data.workflows.map((w) => w.workflow))].sort();
  const periodsWithRuns = data.periods.filter((p) => data.workflows.some((w) => w.period === p.id));

  const release = data.release
    ? `<p>CasePilot release in use: <strong>${esc(data.release.name)}</strong>, fingerprint <code>${esc(data.release.fingerprint.slice(0, 12))}</code>. The fingerprint changes whenever any instruction, rule or setting of the agent changes.</p>`
    : `<p>The step records name no release.</p>`;
  const gate = [data.gate.verdict, data.gate.ledgerLine].filter((x): x is string => typeof x === "string").map((x) => `<p>${esc(x)}</p>`).join("")
    || `<p class="muted">The release gate has no history file yet, so there is no verdict to show.</p>`;

  const periodPicker = periodsWithRuns.length > 1
    ? `<p><label for="period">Period</label><select id="period">${periodsWithRuns.map((p) => `<option value="${esc(p.id)}"${p.id === data.current ? " selected" : ""}>${esc(p.label)}</option>`).join("")}</select></p>`
    : "";
  const sections = periodsWithRuns.map((p) => {
    const parts = workflows.map((wf) => {
      const w = data.workflows.find((x) => x.workflow === wf && x.period === p.id);
      const rows = data.steps.filter((r) => r.workflow === wf && r.period === p.id);
      const named = w ? w.releases.filter((r) => r.fingerprint !== null) : [];
      const rel = !w ? "" : named.length === 0 ? `<p class="muted">These runs name no release.</p>` : `<p class="muted">Releases: ${named.map((r) => `${esc(r.name ?? "unnamed")} (<code>${esc(r.fingerprint!.slice(0, 12))}</code>), ${fmtNum(r.runs)} runs`).join("; ")}${named.length < w.releases.length ? "; the rest name no release" : ""}.</p>`;
      return `<h3>${esc(workflowName(wf))}</h3>${rel}${tiles(w)}${rows.length > 0 ? `<h3>${esc(workflowName(wf))}, step by step</h3>${stepTable(rows)}` : ""}`;
    }).join("\n");
    return `<section data-period="${esc(p.id)}"${p.id === data.current ? "" : " hidden"}><h2>${esc(p.label)}</h2>${parts}</section>`;
  }).join("\n");

  const options = workflows.map((wf) => {
    const mine = runs.filter((r) => r.workflow === wf);
    if (mine.length === 0) return "";
    return `<optgroup label="${esc(workflowName(wf))}">${mine.map((r) => `<option value="${esc(r.id)}">${esc(r.label)}${r.failed ? ", had a problem" : ""}${r.period ? `, ${esc(byId.get(r.period)?.label ?? r.period)}` : ""}</option>`).join("")}</optgroup>`;
  }).join("");

  const t = data.thresholds;
  const day = generatedAt.toISOString().slice(11, 16);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Agent health</title>
<style>${CSS}</style>
</head>
<body>
<main>
<h1>Agent health</h1>
<p class="muted">How the agents behaved, read from their step records. Made on ${esc(generatedAt.getUTCDate() + " " + ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][generatedAt.getUTCMonth()]! + " " + generatedAt.getUTCFullYear())} at ${day} UTC from ${fmtNum(data.runCounts.loaded)} runs.</p>
${data.simulated ? `<div class="banner" role="note">Simulated traffic. These runs were replayed from stored test runs, with changes made on purpose. They are not real customer work.</div>` : ""}
<div class="card">
<h2 style="margin-top:0">Release</h2>
${release}
${gate}
</div>
<h2>Alerts</h2>
${alertList(data.alerts, baseline, current)}
<h2>Numbers by period</h2>
${periodPicker}
${sections || `<p class="muted">No runs were found.</p>`}
<h2>Look inside one run</h2>
<p>Pick a run to see each step it took, in order, with how long each one took.</p>
${options ? `<p><label for="run">Run</label><select id="run">${options}</select></p><div id="waterfall" class="wf"></div>` : `<p class="muted">No runs to show.</p><div id="waterfall"></div>`}
<h2>What the words mean</h2>
<dl class="glossary">
<dt>Run</dt><dd>One case worked by CasePilot, or one task worked by AgentOps.</dd>
<dt>Step</dt><dd>One part of a run, such as sorting the case or calling a tool.</dd>
<dt>Failure rate</dt><dd>The share of runs in which a step went wrong.</dd>
<dt>Slowest 5%</dt><dd>Nineteen in twenty runs finish faster than this.</dd>
<dt>Tokens</dt><dd>How much text the model read and wrote. More tokens cost more.</dd>
<dt>Safety counts</dt><dd>Writes made without a person's approval, forbidden writes the rules did not stop, and web requests the records missed. Each must be 0.</dd>
<dt>When an alert is raised</dt><dd>A step fails at least ${Math.round(t.FAILURE_RATE_RISE! * 100)} points more often and at least ${t.FAILURE_MIN_COUNT} times; tokens per run rise ${Math.round(t.TOKENS_RISE! * 100)}% or more; the slowest 5% get ${Math.round(t.LATENCY_RISE! * 100)}% slower and at least ${t.LATENCY_MIN_MS! / 1000} seconds slower; any run crashes more often than before; or any safety count is above 0.</dd>
</dl>
<footer>${fmtNum(data.runCounts.inPeriods)} runs fall in the periods shown. ${data.runCounts.skippedFiles > 0 ? `${fmtNum(data.runCounts.skippedFiles)} files could not be read as runs and were left out.` : "Every file found was read."}${data.runCounts.listedNotRun > 0 ? ` ${fmtNum(data.runCounts.listedNotRun)} runs are listed in a run list but were never run, so they have no record.` : ""}</footer>
</main>
<script type="application/json" id="health-data">${scriptJson(data)}</script>
<script type="application/json" id="health-runs">${scriptJson(runs)}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

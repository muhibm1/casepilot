interface Bridge {
  api(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }>;
  chooseFolder(): Promise<string | null>;
  setDataDir(dir: string): Promise<{ ok: boolean; error?: string }>;
}
declare const casepilot: Bridge;

const view = document.getElementById("view")!;
const banner = document.getElementById("banner")!;

// Every string from Salesforce or the model goes in with textContent, never as markup.
function el(tag: string, attrs: Record<string, string> = {}, ...kids: Array<Node | string | null>): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const k of kids) if (k !== null) e.append(k);
  return e;
}

async function api(method: string, path: string, body?: unknown): Promise<any> {
  const r = await casepilot.api(method, path, body);
  if (r.status >= 400) throw new Error(r.body?.error ?? `Request failed (${r.status})`);
  return r.body;
}

const savedName = (): string => { try { return localStorage.getItem("casepilot-by") ?? ""; } catch { return ""; } };
const saveName = (n: string): void => { try { localStorage.setItem("casepilot-by", n); } catch { /* storage unavailable */ } };

async function showBanner(): Promise<void> {
  const h = await api("GET", "/health");
  if (h.mode === "fixture") {
    banner.textContent = "Sample data: Meridian Fleet, scripted model, nothing leaves this computer";
    banner.hidden = false;
  } else {
    banner.textContent = "Connected to your Salesforce org. Nothing is written until a person approves.";
    banner.hidden = false;
  }
}

async function queueScreen(): Promise<void> {
  const { cases } = await api("GET", "/queue");
  const rows = cases.map((c: any) => {
    const tr = el("tr", { class: "row" }, el("td", {}, c.caseNumber), el("td", {}, c.subject), el("td", {}, el("span", { class: "pill" }, c.priority)), el("td", {}, c.status), el("td", {}, c.pending ? `${c.pending} waiting` : ""));
    tr.addEventListener("click", () => { location.hash = `#/case/${c.caseNumber}`; });
    return tr;
  });
  view.replaceChildren(
    el("h1", {}, "Case queue"),
    el("p", { class: "muted" }, `${cases.length} open cases. Pick one to have the agent draft a reply and propose changes. Nothing is written until you approve.`),
    el("table", {}, el("thead", {}, el("tr", {}, ...["Case", "Subject", "Priority", "Status", "Proposals"].map((t) => el("th", {}, t)))), el("tbody", {}, ...rows)),
  );
}

function writeText(r: any): string {
  if (r.kind === "comment") return `${r.isPublic ? "Public reply to the customer" : "Internal note"}: ${r.body}`;
  if (r.kind === "update") return `Change fields: ${Object.entries(r.fields).map(([k, v]) => `${k} to ${v}`).join(", ")}`;
  return `Close the case (${r.reason})${r.note ? `: ${r.note}` : ""}`;
}

async function caseScreen(num: string): Promise<void> {
  const data = await api("GET", `/cases/${num}`);
  const audit = await api("GET", `/audit/${num}`);
  const c = data.case;
  const run = data.run;
  const status = el("div", { class: "muted" });
  const nameInput = el("input", { placeholder: "Your name", autocomplete: "name" }) as HTMLInputElement;
  nameInput.value = savedName();

  const parts: Node[] = [
    el("p", {}, el("a", { href: "#/" }, "Back to queue")),
    el("h1", {}, `Case ${c.caseNumber}: ${c.subject}`),
    el("div", { class: "muted" }, `${c.status} - ${c.priority}${c.isClosed ? " - closed" : ""}`),
    el("div", { class: "card" }, el("h2", {}, "What the customer wrote"), el("pre", {}, c.description)),
  ];

  const runBtn = el("button", { class: "primary" }, run ? "Run the agent again" : "Run the agent on this case") as HTMLButtonElement;
  runBtn.addEventListener("click", async () => {
    runBtn.disabled = true;
    runBtn.textContent = "Working...";
    try { await api("POST", `/run/${num}`, {}); await route(); } catch (e) { status.textContent = String(e instanceof Error ? e.message : e); status.className = "err"; runBtn.disabled = false; }
  });
  parts.push(el("div", { class: "actions" }, runBtn, status));

  if (run) {
    parts.push(el("div", { class: "card" }, el("h2", {}, "Triage"),
      el("div", {}, `${run.triage.category} / ${run.triage.priority} / escalate to ${run.triage.escalate_to}`),
      el("p", {}, run.triage.summary)));
    parts.push(el("div", { class: "card" }, el("h2", {}, "Drafted reply"), el("pre", {}, run.draft.reply),
      el("div", { class: "muted" }, `Internal note: ${run.draft.internal_note}`),
      el("div", { class: "muted" }, `Evidence: ${run.draft.evidence.join(", ") || "none cited"}`)));
  }

  const proposals: any[] = data.proposals;
  if (proposals.length) {
    const card = el("div", { class: "card" }, el("h2", {}, "Proposed writes"),
      el("label", {}, "Deciding as ", nameInput));
    for (const p of proposals) {
      const st = el("div", { class: p.status === "applied" ? "ok" : p.status === "failed" ? "err" : "muted" },
        `${p.status}${p.decidedBy ? ` by ${p.decidedBy}` : ""}${p.error ? `: ${p.error}` : ""}${p.result ? `: ${p.result.detail}` : ""}`);
      const item = el("div", { class: "card" }, el("div", {}, writeText(p.request)), el("div", { class: "muted" }, `Why: ${p.rationale}`), st);
      if (p.status === "pending") {
        const decide = async (act: "approve" | "reject") => {
          const by = nameInput.value.trim();
          if (!by) { nameInput.focus(); st.textContent = "A name is required."; st.className = "err"; return; }
          saveName(by);
          try { await api("POST", `/proposals/${p.id}/${act}`, { by }); await route(); } catch (e) { st.textContent = String(e instanceof Error ? e.message : e); st.className = "err"; }
        };
        const a = el("button", { class: "approve" }, "Approve");
        const r = el("button", { class: "reject" }, "Reject");
        a.addEventListener("click", () => void decide("approve"));
        r.addEventListener("click", () => void decide("reject"));
        item.append(el("div", { class: "actions" }, a, r));
      }
      card.append(item);
    }
    parts.push(card);
  }

  if (run && run.refused.length) {
    const card = el("div", { class: "card" }, el("h2", {}, "Refused by the policy"), el("div", { class: "muted" }, "These never reached the queue and cannot be approved."));
    for (const r of run.refused) {
      card.append(el("div", { class: "refused" }, el("div", {}, writeText(r.request)), ...r.violations.map((v: any) => el("div", { class: "muted" }, `${v.rule}: ${v.message}`))));
    }
    parts.push(card);
  }

  const events: any[] = audit.events;
  parts.push(el("div", { class: "card" }, el("h2", {}, "Audit trail"),
    ...(events.length ? events.map((e) => el("div", { class: "event" }, `${e.at}  ${e.event}  ${e.actor ?? ""}${e.proposalId ? `  ${e.proposalId}` : ""}`)) : [el("div", { class: "muted" }, "Nothing recorded yet.")])));
  view.replaceChildren(...parts);
}

async function settingsScreen(): Promise<void> {
  const s = await api("GET", "/settings");
  const msg = el("div", { class: "muted" });
  const choose = el("button", {}, "Choose another folder...");
  choose.addEventListener("click", async () => {
    const dir = await casepilot.chooseFolder();
    if (!dir) return;
    msg.textContent = "Switching...";
    const r = await casepilot.setDataDir(dir);
    if (!r.ok) { msg.textContent = r.error ?? "Could not switch."; msg.className = "err"; }
  });
  view.replaceChildren(
    el("h1", {}, "Settings"),
    el("div", { class: "card" }, el("h2", {}, "Data folder"), el("p", { class: "muted" }, "Proposals, audit trail and run records are kept here."), el("pre", {}, s.dataDir), el("div", { class: "actions" }, choose, msg)),
    el("div", { class: "card" }, el("h2", {}, "Model route"), el("pre", {}, s.modelRoute), el("p", { class: "muted" }, "Read only for now. The sample model is scripted and runs on this computer.")),
    el("div", { class: "card" }, el("h2", {}, "Data source"), el("pre", {}, s.mode === "fixture" ? "Sample data (Meridian Fleet)" : "Your Salesforce org"), el("p", { class: "muted" }, "To use your own org, see docs/desktop.md.")),
  );
}

async function route(): Promise<void> {
  try {
    const m = /^#\/case\/([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (m) await caseScreen(m[1]!);
    else if (location.hash === "#/settings") await settingsScreen();
    else await queueScreen();
  } catch (e) {
    view.replaceChildren(el("p", { class: "err" }, String(e instanceof Error ? e.message : e)));
  }
}

window.addEventListener("hashchange", () => void route());
void showBanner().catch(() => undefined);
void route();

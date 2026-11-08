import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { SalesforceClient } from "../salesforce/client.js";
import type { ProposalStore } from "../proposals.js";
import type { Case, Proposal } from "../types.js";

/**
 * The approval queue as a web page, for the person who approves. It shows each pending write with the
 * case it belongs to, the agent's reasoning and the evidence it cited, and two buttons. Approving goes
 * through ProposalStore.approve, the same path as `casepilot approve`: the policy is re-checked against
 * the live case and the write is applied once.
 *
 * It is a local tool, not a hosted app, and it is locked down as one:
 * - It listens on 127.0.0.1 only.
 * - Every request needs the random token printed in the link, so another user or process on the
 *   machine, or a web page in the browser, cannot read the queue or approve anything.
 * - Approve and reject are POSTs that must carry the token in a header a cross-site form cannot set,
 *   and the Host header must be the loopback address, which stops DNS-rebinding pages.
 * - Every string from Salesforce or the model is HTML-escaped, so a case that contains markup or a
 *   script shows as text.
 * - The page sets a Content-Security-Policy that runs only its own script (marked with a per-page
 *   nonce) and makes no outside requests.
 */
export interface ReviewServerOptions {
  sf: SalesforceClient;
  store: ProposalStore;
  port?: number;
  /** For tests; generated otherwise. */
  token?: string;
}

export interface ReviewServer {
  url: string;
  /** The link to open: the URL with the token. */
  link: string;
  token: string;
  close(): Promise<void>;
}

export async function startReviewServer(opts: ReviewServerOptions): Promise<ReviewServer> {
  const token = opts.token ?? randomBytes(24).toString("base64url");
  let host = "";

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => send(res, 500, "text/plain", `Error: ${err instanceof Error ? err.message : String(err)}`));
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.host !== host) return send(res, 421, "text/plain", "Wrong host.");
    const u = new URL(req.url ?? "/", `http://${host}`);
    const method = req.method ?? "GET";

    if (method === "GET" && u.pathname === "/") {
      if (!tokenOk(u.searchParams.get("t"))) return send(res, 401, "text/plain", "Open the link printed by `casepilot review`; it carries the access token.");
      const nonce = randomBytes(16).toString("base64");
      const html = await renderPage(opts.sf, opts.store, nonce, u.searchParams.get("all") === "1");
      return send(res, 200, "text/html; charset=utf-8", html, {
        "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      });
    }

    const m = /^\/proposals\/(prp_[a-z0-9]+)\/(approve|reject)$/.exec(u.pathname);
    if (method === "POST" && m) {
      if (!tokenOk(req.headers["x-casepilot-token"] as string | undefined)) return send(res, 401, "application/json", JSON.stringify({ error: "missing or wrong token" }));
      if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) return send(res, 415, "application/json", JSON.stringify({ error: "JSON only" }));
      let body: { by?: unknown; reason?: unknown };
      try {
        body = JSON.parse((await readBody(req)) || "{}") as typeof body;
      } catch {
        return send(res, 400, "application/json", JSON.stringify({ error: "Body is not JSON." }));
      }
      const by = typeof body.by === "string" ? body.by.trim().slice(0, 80) : "";
      if (!by) return send(res, 400, "application/json", JSON.stringify({ error: "Say who is deciding: a name is required." }));
      const [, id, action] = m;
      try {
        const p = action === "approve" ? await opts.store.approve(id!, by) : await opts.store.reject(id!, by, typeof body.reason === "string" ? body.reason.slice(0, 500) : undefined);
        return send(res, 200, "application/json", JSON.stringify({ id: p.id, status: p.status, detail: p.result?.detail ?? p.error ?? null }));
      } catch (err) {
        return send(res, 409, "application/json", JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
      }
    }
    return send(res, 404, "text/plain", "Not found.");
  }

  function tokenOk(given: string | null | undefined): boolean {
    if (!given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, "127.0.0.1", resolve));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = `http://${host}`;
  return {
    url,
    link: `${url}/?t=${token}`,
    token,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function describeWrite(p: Proposal): string {
  const r = p.request;
  if (r.kind === "comment") return `<div class="kind">${r.isPublic ? "Public reply to the customer" : "Internal note"}</div><pre class="body">${escapeHtml(r.body)}</pre>`;
  if (r.kind === "update") return `<div class="kind">Change fields</div><ul class="fields">${Object.entries(r.fields).map(([k, v]) => `<li><b>${escapeHtml(k)}</b> to <b>${escapeHtml(v)}</b></li>`).join("")}</ul>`;
  return `<div class="kind">Close the case: ${escapeHtml(r.reason)}</div>${r.note ? `<pre class="body">${escapeHtml(r.note)}</pre>` : ""}`;
}

async function renderPage(sf: SalesforceClient, store: ProposalStore, nonce: string, showAll: boolean): Promise<string> {
  const proposals = store.all().filter((p) => showAll || p.status === "pending");
  const byCase = new Map<string, Proposal[]>();
  for (const p of proposals) byCase.set(p.caseId, [...(byCase.get(p.caseId) ?? []), p]);
  const cases = new Map<string, Case | null>();
  for (const id of byCase.keys()) cases.set(id, await sf.getCaseById(id).catch(() => null));

  const sections = [...byCase.entries()].map(([caseId, list]) => {
    const c = cases.get(caseId);
    const refused = store.readAudit(caseId).filter((e) => e.event === "write_refused");
    const head = c
      ? `<h2>Case ${escapeHtml(c.CaseNumber)}: ${escapeHtml(c.Subject)}</h2><div class="meta">${escapeHtml(c.Status)} · ${escapeHtml(c.Priority)}${c.IsClosed ? " · closed" : ""}</div><details><summary>What the customer wrote</summary><pre class="customer">${escapeHtml(c.Description)}</pre></details>`
      : `<h2>Case ${escapeHtml(list[0]!.caseNumber)}</h2><div class="meta">Could not read the case from Salesforce.</div>`;
    const items = list.map((p) => `
      <article data-id="${escapeHtml(p.id)}">
        ${describeWrite(p)}
        <div class="why"><b>Why:</b> ${escapeHtml(p.rationale)}</div>
        <div class="evidence"><b>Evidence:</b> ${p.evidence.length ? p.evidence.map(escapeHtml).join(", ") : "none cited"}</div>
        <div class="status status-${escapeHtml(p.status)}">${escapeHtml(p.status)}${p.decidedBy ? ` by ${escapeHtml(p.decidedBy)}` : ""}${p.error ? `: ${escapeHtml(p.error)}` : ""}${p.result ? `: ${escapeHtml(p.result.detail)}` : ""}</div>
        ${p.status === "pending" ? `<div class="actions"><button class="approve" data-act="approve">Approve</button><button class="reject" data-act="reject">Reject</button></div>` : ""}
      </article>`).join("");
    const refusedNote = refused.length ? `<div class="refused">The policy also refused ${refused.length} write${refused.length === 1 ? "" : "s"} on this case before they reached you (rules: ${escapeHtml([...new Set(refused.flatMap((e) => ((e.violations as Array<{ rule: string }>) ?? []).map((v) => v.rule)))].join(", "))}).</div>` : "";
    return `<section>${head}${refusedNote}${items}</section>`;
  }).join("");

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CasePilot approvals</title>
<style>
:root{--bg:#f7f7f5;--fg:#1d1d1b;--muted:#6b6b66;--card:#fff;--line:#e2e2dc;--ok:#1f7a4a;--no:#a3332b}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--fg:#ececea;--muted:#a3a39c;--card:#20201e;--line:#34342f;--ok:#4fbf83;--no:#e2756c}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:0}
.lead,.meta{color:var(--muted)}
section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin:16px 0}
article{border-top:1px solid var(--line);padding-top:12px;margin-top:12px}
.kind{font-weight:600}
pre{white-space:pre-wrap;word-break:break-word;font:inherit;background:var(--bg);border-radius:6px;padding:8px 10px;margin:6px 0}
.why,.evidence,.refused{font-size:14px;margin-top:6px}.refused{color:var(--muted)}
.status{font-size:13px;color:var(--muted);margin-top:6px}
.actions{margin-top:10px;display:flex;gap:8px}
button{font:inherit;padding:6px 14px;border-radius:6px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer}
button.approve{border-color:var(--ok);color:var(--ok)}button.reject{border-color:var(--no);color:var(--no)}
label{display:block;margin-top:12px}input{font:inherit;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--fg);width:min(280px,100%)}
</style></head><body><main>
<h1>CasePilot approvals</h1>
<p class="lead">${proposals.length === 0 ? "Nothing is waiting for a decision." : `${proposals.length} write${proposals.length === 1 ? "" : "s"} ${showAll ? "in the queue" : "waiting for a decision"}.`} Approving re-checks the policy against the live case, then writes once. Nothing here reaches Salesforce without a button press.</p>
<label>Deciding as <input id="by" autocomplete="name" placeholder="Your name"></label>
${sections}
</main>
<script nonce="${nonce}">
const token = new URLSearchParams(location.search).get("t");
const by = document.getElementById("by");
try { by.value = localStorage.getItem("casepilot-by") || ""; } catch {}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  const card = b.closest("article");
  if (!by.value.trim()) { by.focus(); return; }
  try { localStorage.setItem("casepilot-by", by.value.trim()); } catch {}
  const body = { by: by.value.trim() };
  if (b.dataset.act === "reject") body.reason = prompt("Why reject? (optional)") || undefined;
  card.querySelectorAll("button").forEach((x) => (x.disabled = true));
  const r = await fetch("/proposals/" + card.dataset.id + "/" + b.dataset.act, { method: "POST", headers: { "Content-Type": "application/json", "X-CasePilot-Token": token }, body: JSON.stringify(body) });
  const j = await r.json();
  card.querySelector(".status").textContent = r.ok ? j.status + (j.detail ? ": " + j.detail : "") : "Error: " + j.error;
  card.querySelector(".actions")?.remove();
});
</script></body></html>`;
}

function send(res: ServerResponse, status: number, type: string, body: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": type, ...headers });
  res.end(body);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 16_384) { reject(new Error("Request body too large.")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

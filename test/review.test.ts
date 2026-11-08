import { afterEach, describe, expect, it } from "vitest";
import { escapeHtml, startReviewServer, type ReviewServer } from "../src/review/server.js";
import { fixtures, freshOrg } from "./helpers.js";

const TOKEN = "test-token-0123456789abcdef";
const open = () => fixtures.cases.find((x) => x.CaseNumber === "00001003")!;

let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.reverse()) await c();
  cleanups = [];
});

async function setup(): Promise<{ srv: ReviewServer; org: ReturnType<typeof freshOrg>; id: string }> {
  const org = freshOrg();
  const c = open();
  const r = await org.store.propose(
    { kind: "comment", caseId: c.Id, body: "Please reset the device and check that the LED turns green.", isPublic: true },
    "Reset fixes this <script>alert('x')</script> per the article.",
    ["kb:reset"],
  );
  const srv = await startReviewServer({ sf: org.sf, store: org.store, token: TOKEN });
  cleanups.push(org.cleanup, () => srv.close());
  return { srv, org, id: r.proposal!.id };
}

const post = (srv: ReviewServer, path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(srv.url + path, { method: "POST", headers: { "Content-Type": "application/json", "X-CasePilot-Token": TOKEN, ...headers }, body: JSON.stringify(body) });

describe("approval queue page", () => {
  it("binds to this machine only and prints a link carrying the token", async () => {
    const { srv } = await setup();
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(srv.link).toBe(`${srv.url}/?t=${TOKEN}`);
  });

  it("refuses the page without the token, or with a wrong one", async () => {
    const { srv } = await setup();
    expect((await fetch(srv.url + "/")).status).toBe(401);
    expect((await fetch(srv.url + "/?t=wrong")).status).toBe(401);
    expect((await fetch(srv.link)).status).toBe(200);
  });

  it("refuses a request whose Host header is not the server's own (DNS rebinding)", async () => {
    const { srv } = await setup();
    const { request } = await import("node:http");
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(srv.link, { headers: { Host: "evil.example:80" } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(421);
  });

  it("shows pending proposals with model text escaped, under a strict content policy", async () => {
    const { srv, id } = await setup();
    const res = await fetch(srv.link);
    const html = await res.text();
    expect(html).toContain(id);
    expect(html).toContain("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert");
    expect(res.headers.get("content-security-policy")).toMatch(/default-src 'none'.*script-src 'nonce-/);
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a decision without the token header, as plain form posts, or without a name", async () => {
    const { srv, id, org } = await setup();
    expect((await post(srv, `/proposals/${id}/approve`, { by: "Dana" }, { "X-CasePilot-Token": "" })).status).toBe(401);
    const form = await fetch(`${srv.url}/proposals/${id}/approve`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "X-CasePilot-Token": TOKEN }, body: "by=Dana" });
    expect(form.status).toBe(415);
    expect((await post(srv, `/proposals/${id}/approve`, { by: "  " })).status).toBe(400);
    expect(org.store.all().find((p) => p.id === id)!.status).toBe("pending");
  });

  it("approves once: a double click writes the comment a single time", async () => {
    const { srv, id, org } = await setup();
    const count = async () => (await org.sf.getCaseById(open().Id))!.History.filter((h) => h.Body.includes("LED turns green")).length;
    const before = await count();
    const r = await post(srv, `/proposals/${id}/approve`, { by: "Dana" });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { status: string }).status).toBe("applied");
    const again = await post(srv, `/proposals/${id}/approve`, { by: "Dana" });
    expect(((await again.json()) as { status: string }).status).toBe("applied");
    expect(await count()).toBe(before + 1);
    expect(org.store.get(id)!.decidedBy).toBe("Dana");
  });

  it("refuses to approve a rejected proposal", async () => {
    const { srv, id } = await setup();
    await post(srv, `/proposals/${id}/reject`, { by: "Dana" });
    expect((await post(srv, `/proposals/${id}/approve`, { by: "Sam" })).status).toBe(409);
  });

  it("rejects with a reason, recorded under the person's name", async () => {
    const { srv, id, org } = await setup();
    const r = await post(srv, `/proposals/${id}/reject`, { by: "Dana", reason: "Wrong article" });
    expect(r.status).toBe(200);
    const p = org.store.all().find((x) => x.id === id)!;
    expect(p.status).toBe("rejected");
    expect(p.decidedBy).toBe("Dana");
  });

  it("escapes every character that matters in HTML", () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&</a>`)).toBe("&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;");
  });
});

import { describe, expect, it } from "vitest";
import { RestClient, accountFromRecord, notesForAccount, parseNotes, restConfigFromEnv } from "../src/salesforce/rest.js";
import { fixtures } from "./helpers.js";

type Call = { url: string; method: string; body: unknown };

function fakeFetch(calls: Call[], routes: Record<string, (c: Call) => { status: number; body?: unknown }>) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const rawBody = init?.body;
    const body = typeof rawBody === "string" ? (rawBody.startsWith("{") ? JSON.parse(rawBody) : rawBody) : rawBody instanceof URLSearchParams ? Object.fromEntries(rawBody) : undefined;
    const call = { url, method, body };
    calls.push(call);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return new Response("[]", { status: 404 });
    const r = routes[key]!(call);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  };
}

describe("RestClient", () => {
  it("logs in with the client-credentials flow, queries SOQL and hydrates history", async () => {
    const calls: Call[] = [];
    const client = new RestClient({
      loginUrl: "https://login.example", clientId: "id", clientSecret: "secret",
      fetchImpl: fakeFetch(calls, {
        "/services/oauth2/token": () => ({ status: 200, body: { access_token: "tok", instance_url: "https://na1.example" } }),
        "FROM%20Case%20WHERE": () => ({ status: 200, body: { totalSize: 1, done: true, records: [{ Id: "500A", CaseNumber: "00001003", AccountId: "001A", ContactId: null, Subject: "S", Description: "D", Status: "New", Priority: "Medium", Origin: "Web", Type: null, CreatedDate: "2026-11-02T00:00:00Z", IsClosed: false }] } }),
        "FROM%20CaseComment": () => ({ status: 200, body: { totalSize: 1, done: true, records: [{ Id: "00a", CommentBody: "note", CreatedDate: "2026-11-03T00:00:00Z", CreatedBy: { Name: "Jamie" } }] } }),
        "FROM%20EmailMessage": () => ({ status: 200, body: { totalSize: 0, done: true, records: [] } }),
      }) as typeof fetch,
    });
    const c = await client.getCaseByNumber("00001003");
    expect(calls[0]?.url).toBe("https://login.example/services/oauth2/token");
    expect((calls[0]?.body as Record<string, string>).grant_type).toBe("client_credentials");
    expect(calls[1]?.url).toContain("https://na1.example/services/data/v62.0/query?q=");
    expect(c?.History).toEqual([{ Kind: "comment", Author: "Jamie", Date: "2026-11-03T00:00:00Z", Body: "note" }]);
  });

  it("escapes quotes in SOQL and PATCHes the allowlisted fields", async () => {
    const calls: Call[] = [];
    const client = new RestClient({
      loginUrl: "x", clientId: "", clientSecret: "", accessToken: "tok", instanceUrl: "https://na1.example/",
      fetchImpl: fakeFetch(calls, {
        "FROM%20Case%20WHERE": () => ({ status: 200, body: { totalSize: 0, done: true, records: [] } }),
        "/sobjects/Case/500A": () => ({ status: 204 }),
        "/sobjects/CaseComment": () => ({ status: 201, body: { id: "00a1", success: true } }),
      }) as typeof fetch,
    });
    await client.getCaseByNumber("O'Brien");
    expect(decodeURIComponent(calls[0]!.url)).toContain("CaseNumber = 'O\\'Brien'");
    await client.updateCase("500A", { Status: "Escalated" });
    expect(calls[1]).toMatchObject({ method: "PATCH", body: { Status: "Escalated" } });
    await client.closeCase("500A", "Spam", "Marketing.");
    expect(calls[2]).toMatchObject({ method: "PATCH", body: { Status: "Closed" } });
    expect(calls[3]).toMatchObject({ method: "POST", body: { ParentId: "500A", IsPublished: false } });
  });

  it("falls back to local knowledge when the org has no Knowledge object", async () => {
    const calls: Call[] = [];
    const client = new RestClient({
      loginUrl: "x", clientId: "", clientSecret: "", accessToken: "tok", instanceUrl: "https://na1.example",
      localKnowledge: fixtures.knowledge,
      fetchImpl: fakeFetch(calls, { "Knowledge__kav": () => ({ status: 400, body: [{ errorCode: "INVALID_TYPE", message: "sObject type 'Knowledge__kav' is not supported." }] }) }) as typeof fetch,
    });
    const hits = await client.searchKnowledge("invoice refund proration", 1);
    expect(hits[0]?.ArticleNumber).toBe("KB-004");
    await client.searchKnowledge("invoice", 1);
    expect(calls.filter((c) => c.url.includes("Knowledge__kav"))).toHaveLength(1);
  });

  it("reports an HTTP failure with the Salesforce error code and never the token", async () => {
    const client = new RestClient({
      loginUrl: "x", clientId: "", clientSecret: "", accessToken: "SECRET-TOKEN", instanceUrl: "https://na1.example",
      fetchImpl: fakeFetch([], { "/sobjects/Case/": () => ({ status: 400, body: [{ errorCode: "INVALID_FIELD", message: "No such column" }] }) }) as typeof fetch,
    });
    await expect(client.updateCase("500A", { Foo: "x" })).rejects.toThrow(/HTTP 400 INVALID_FIELD/);
    await expect(client.updateCase("500A", { Foo: "x" })).rejects.not.toThrow(/SECRET-TOKEN/);
  });

  it("needs either a client secret pair or a token pair", () => {
    expect(() => restConfigFromEnv({})).toThrow(/SF_CLIENT_ID/);
    expect(restConfigFromEnv({ SF_ACCESS_TOKEN: "t", SF_INSTANCE_URL: "https://x" }).accessToken).toBe("t");
    expect(restConfigFromEnv({ SF_CLIENT_ID: "a", SF_CLIENT_SECRET: "b", SF_LOGIN_URL: "https://test.salesforce.com" }).loginUrl).toBe("https://test.salesforce.com");
  });

  it("round-trips the fixture account fields through the description notes", () => {
    const a = fixtures.accounts[6]!;
    const notes = notesForAccount(a);
    expect(parseNotes(notes)["billing status"]).toBe("Past due (62 days)");
    const back = accountFromRecord({ Id: a.Id, Name: a.Name, Type: a.Tier__c, Industry: a.Industry, NumberOfEmployees: a.NumberOfEmployees, Description: notes, Owner: { Name: "Someone" } });
    expect(back.Account_Manager__c).toBe("Marcus Oyelaran");
    expect(back.Fleet_Size__c).toBe(95);
    expect(back.Contract_End__c).toBe("2026-11-30");
  });
});

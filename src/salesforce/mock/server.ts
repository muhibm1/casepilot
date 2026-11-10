import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { API_VERSION, MockOrg, type MockOrgOptions, type MockResponse } from "./org.js";

/**
 * Failures a real org produces that a client has to survive. Each fault fires for the next `times`
 * matching requests, then is spent.
 * - "unavailable": HTTP 503 SERVER_UNAVAILABLE, nothing written.
 * - "row-lock": HTTP 400 UNABLE_TO_LOCK_ROW, nothing written (another transaction holds the case).
 * - "lost-response": the write is committed, then the connection drops before the reply. The client
 *   sees a network error and cannot know the write landed; this is the case that makes blind retries
 *   produce duplicate comments.
 */
export interface Fault {
  kind: "unavailable" | "row-lock" | "lost-response";
  method?: string;
  pathIncludes?: string;
  times?: number;
}

export interface MockServer {
  org: MockOrg;
  url: string;
  /** Adds a fault for upcoming requests. */
  inject(fault: Fault): void;
  close(): Promise<void>;
}

const BASE = `/services/data/${API_VERSION}`;

/** Starts the mock org on 127.0.0.1. Port 0 picks a free port; the URL is both the login URL and the instance URL. */
export async function startMockServer(options: MockOrgOptions & { port?: number } = {}): Promise<MockServer> {
  const org = new MockOrg(options);
  const faults: Array<Required<Pick<Fault, "kind">> & Fault & { left: number }> = [];
  let url = "";

  const server: Server = createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => send(res, { status: 500, body: [{ errorCode: "UNKNOWN_EXCEPTION", message: err instanceof Error ? err.message : String(err) }] }));
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const u = new URL(req.url ?? "/", "http://mock");
    const raw = await readBody(req);
    const entry: MockOrg["log"][number] = { at: new Date().toISOString(), method, path: u.pathname + u.search, user: null, status: 0 };
    org.log.push(entry);
    const reply = (r: MockResponse) => {
      entry.status = r.status;
      send(res, r, org.limitHeader());
    };

    if (u.pathname === "/services/oauth2/token" && method === "POST") {
      const r = org.token(new URLSearchParams(raw));
      if (r.status === 200) (r.body as Record<string, string>).instance_url = url;
      return reply(r);
    }
    if (u.pathname === "/services/data" || u.pathname === "/services/data/") {
      return reply({ status: 200, body: [{ label: "Winter '25", url: BASE, version: API_VERSION.slice(1) }] });
    }
    if (!u.pathname.startsWith(BASE + "/") && u.pathname !== BASE) return reply({ status: 404, body: [{ errorCode: "NOT_FOUND", message: "The requested resource does not exist" }] });

    const auth = org.authorize(req.headers.authorization);
    if ("status" in auth) return reply(auth);
    entry.user = auth.userId === org.adminUserId ? "admin" : "integration";
    const spent = org.meter();
    if (spent) return reply(spent);

    const fault = takeFault(method, u.pathname + u.search);
    if (fault?.kind === "unavailable") return reply({ status: 503, body: [{ errorCode: "SERVER_UNAVAILABLE", message: "Server temporarily unavailable" }] });
    if (fault?.kind === "row-lock") return reply({ status: 400, body: [{ errorCode: "UNABLE_TO_LOCK_ROW", message: "unable to obtain exclusive access to this record or 1 records" }] });

    let body: unknown;
    if (raw && (method === "POST" || method === "PATCH")) {
      try {
        body = JSON.parse(raw);
      } catch {
        return reply({ status: 400, body: [{ errorCode: "JSON_PARSER_ERROR", message: "Unexpected character in request body" }] });
      }
      entry.body = body;
    }

    const rest = u.pathname.slice(BASE.length).split("/").filter(Boolean);
    let r: MockResponse;
    if (rest[0] === "limits" && rest.length === 1 && method === "GET") r = org.limits(auth.userId);
    else if (rest[0] === "query" && rest.length === 1 && method === "GET") {
      const q = u.searchParams.get("q");
      r = q ? org.query(auth.userId, q) : { status: 400, body: [{ errorCode: "MALFORMED_QUERY", message: "A query string has to be specified" }] };
    } else if (rest[0] === "query" && rest.length === 2 && method === "GET") r = org.queryMore(rest[1]!);
    else if (rest[0] === "sobjects" && rest.length === 3 && rest[2] === "describe" && method === "GET") r = org.describe(auth.userId, rest[1]!);
    else if (rest[0] === "sobjects" && rest.length === 2 && method === "POST") r = org.create(auth.userId, rest[1]!, body);
    else if (rest[0] === "sobjects" && rest.length === 3 && method === "PATCH") r = org.update(auth.userId, rest[1]!, rest[2]!, body);
    else if (rest[0] === "sobjects" && rest.length === 3 && method === "GET") r = retrieve(auth.userId, rest[1]!, rest[2]!);
    else if (rest[0] === "sobjects" && (rest.length === 2 || rest.length === 3)) {
      r = { status: 405, body: [{ errorCode: "METHOD_NOT_ALLOWED", message: `HTTP Method '${method}' not allowed. Allowed are ${rest.length === 2 ? "GET,HEAD,POST" : "GET,PATCH,HEAD"}` }] };
    } else r = { status: 404, body: [{ errorCode: "NOT_FOUND", message: "The requested resource does not exist" }] };

    if (fault?.kind === "lost-response") {
      entry.status = -r.status;
      res.socket?.destroy();
      return;
    }
    return reply(r);
  }

  function retrieve(userId: string, object: string, id: string): MockResponse {
    const d = org.describe(userId, object);
    if (d.status !== 200) return d;
    const name = (d.body as { name: string }).name;
    const rec = org.get(name, id);
    if (!rec || id.slice(0, 3) !== (d.body as { keyPrefix: string }).keyPrefix) return { status: 404, body: [{ errorCode: "NOT_FOUND", message: "The requested resource does not exist" }] };
    return { status: 200, body: { attributes: { type: name, url: `${BASE}/sobjects/${name}/${rec.Id as string}` }, ...rec } };
  }

  function takeFault(method: string, path: string) {
    const i = faults.findIndex((f) => (!f.method || f.method === method) && (!f.pathIncludes || path.includes(f.pathIncludes)));
    if (i < 0) return undefined;
    const f = faults[i]!;
    if (--f.left <= 0) faults.splice(i, 1);
    return f;
  }

  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    org,
    url,
    inject: (f) => faults.push({ ...f, left: f.times ?? 1 }),
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

function send(res: ServerResponse, r: MockResponse, extra: Record<string, string> = {}): void {
  if (res.headersSent) return;
  const headers: Record<string, string> = { ...extra, ...(r.headers ?? {}) };
  if (r.body !== undefined) headers["Content-Type"] = "application/json;charset=UTF-8";
  res.writeHead(r.status, headers);
  res.end(r.body === undefined ? undefined : JSON.stringify(r.body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

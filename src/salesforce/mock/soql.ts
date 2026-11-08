/**
 * A small SOQL parser and evaluator for the mock org. It covers the subset CasePilot and its seed
 * script use, and fails the way Salesforce fails on anything outside it (MALFORMED_QUERY), so a
 * query that works here and silently means something else in a real org is not possible.
 *
 * Supported: SELECT field, Relationship.Field ... FROM Object
 *            [WHERE cond {AND|OR cond}, parentheses, NOT]
 *            [ORDER BY field [ASC|DESC] [NULLS FIRST|LAST], ...] [LIMIT n] [OFFSET n]
 * Conditions: = != <> < <= > >= LIKE IN (...) NOT IN (...), with 'strings' (backslash escapes),
 *             numbers, true, false, null and unquoted date-time literals.
 */

export type Literal = string | number | boolean | null;

export type Expr =
  | { op: "and" | "or"; left: Expr; right: Expr }
  | { op: "not"; expr: Expr }
  | { op: "cmp"; field: string; cmp: "=" | "!=" | "<" | "<=" | ">" | ">=" | "like"; value: Literal }
  | { op: "in"; field: string; negate: boolean; values: Literal[] };

export interface Query {
  fields: string[];
  object: string;
  where: Expr | null;
  orderBy: Array<{ field: string; desc: boolean; nullsLast: boolean }>;
  limit: number | null;
  offset: number | null;
}

export class SoqlError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

type Tok = { t: "word" | "str" | "num" | "sym"; v: string; pos: number };

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === "'") {
      let s = "";
      const start = i++;
      for (;;) {
        if (i >= src.length) throw new SoqlError("MALFORMED_QUERY", `unexpected end of query: unterminated string starting at ${start}`);
        const c = src[i]!;
        if (c === "\\") {
          const n = src[i + 1];
          if (n === undefined) throw new SoqlError("MALFORMED_QUERY", "unexpected end of query after backslash");
          const map: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "'": "'", '"': '"', "\\": "\\", _: "\\_", "%": "\\%" };
          const m = map[n];
          if (m === undefined) throw new SoqlError("MALFORMED_QUERY", `Invalid string literal: illegal escape sequence \\${n}`);
          s += m;
          i += 2;
          continue;
        }
        if (c === "'") { i++; break; }
        s += c;
        i++;
      }
      out.push({ t: "str", v: s, pos: start });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^-?\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})|^-?\d+(\.\d+)?/.exec(src.slice(i));
      if (m) { out.push({ t: m[0].includes("T") ? "str" : "num", v: m[0], pos: i }); i += m[0].length; continue; }
    }
    if (/[A-Za-z_]/.test(ch)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(src.slice(i))!;
      out.push({ t: "word", v: m[0], pos: i });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "!=" || two === "<>" || two === "<=" || two === ">=") { out.push({ t: "sym", v: two === "<>" ? "!=" : two, pos: i }); i += 2; continue; }
    if ("=<>(),".includes(ch)) { out.push({ t: "sym", v: ch, pos: i }); i++; continue; }
    throw new SoqlError("MALFORMED_QUERY", `unexpected token: '${ch}'`);
  }
  return out;
}

export function parseSoql(src: string): Query {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const kw = (word: string) => peek()?.t === "word" && peek()!.v.toUpperCase() === word;
  const eatKw = (word: string) => {
    if (!kw(word)) throw new SoqlError("MALFORMED_QUERY", `unexpected token: '${peek()?.v ?? "end of query"}', expected ${word}`);
    p++;
  };
  const eatSym = (s: string) => {
    if (peek()?.t !== "sym" || peek()!.v !== s) throw new SoqlError("MALFORMED_QUERY", `unexpected token: '${peek()?.v ?? "end of query"}', expected '${s}'`);
    p++;
  };
  const word = (): string => {
    const t = peek();
    if (t?.t !== "word") throw new SoqlError("MALFORMED_QUERY", `unexpected token: '${t?.v ?? "end of query"}'`);
    p++;
    return t.v;
  };
  const literal = (): Literal => {
    const t = peek();
    if (!t) throw new SoqlError("MALFORMED_QUERY", "unexpected end of query");
    p++;
    if (t.t === "str") return t.v;
    if (t.t === "num") return Number(t.v);
    if (t.t === "word") {
      const u = t.v.toUpperCase();
      if (u === "TRUE") return true;
      if (u === "FALSE") return false;
      if (u === "NULL") return null;
    }
    throw new SoqlError("MALFORMED_QUERY", `unexpected token: '${t.v}'`);
  };

  eatKw("SELECT");
  const fields = [word()];
  while (peek()?.v === ",") { p++; fields.push(word()); }
  eatKw("FROM");
  const object = word();

  const parseOr = (): Expr => {
    let left = parseAnd();
    while (kw("OR")) { p++; left = { op: "or", left, right: parseAnd() }; }
    return left;
  };
  const parseAnd = (): Expr => {
    let left = parseUnary();
    while (kw("AND")) { p++; left = { op: "and", left, right: parseUnary() }; }
    return left;
  };
  const parseUnary = (): Expr => {
    if (kw("NOT")) { p++; return { op: "not", expr: parseUnary() }; }
    if (peek()?.v === "(") { p++; const e = parseOr(); eatSym(")"); return e; }
    const field = word();
    if (kw("NOT")) { p++; eatKw("IN"); return { op: "in", field, negate: true, values: list() }; }
    if (kw("IN")) { p++; return { op: "in", field, negate: false, values: list() }; }
    if (kw("LIKE")) { p++; return { op: "cmp", field, cmp: "like", value: literal() }; }
    const t = peek();
    if (t?.t !== "sym" || !["=", "!=", "<", "<=", ">", ">="].includes(t.v)) throw new SoqlError("MALFORMED_QUERY", `unexpected token: '${t?.v ?? "end of query"}'`);
    p++;
    return { op: "cmp", field, cmp: t.v as "=", value: literal() };
  };
  const list = (): Literal[] => {
    eatSym("(");
    const vals = [literal()];
    while (peek()?.v === ",") { p++; vals.push(literal()); }
    eatSym(")");
    return vals;
  };

  let where: Expr | null = null;
  if (kw("WHERE")) { p++; where = parseOr(); }
  const orderBy: Query["orderBy"] = [];
  if (kw("ORDER")) {
    p++;
    eatKw("BY");
    for (;;) {
      const field = word();
      let desc = false;
      if (kw("ASC")) p++;
      else if (kw("DESC")) { p++; desc = true; }
      let nullsLast = desc;
      if (kw("NULLS")) {
        p++;
        if (kw("FIRST")) { p++; nullsLast = false; } else { eatKw("LAST"); nullsLast = true; }
      }
      orderBy.push({ field, desc, nullsLast });
      if (peek()?.v === ",") { p++; continue; }
      break;
    }
  }
  let limit: number | null = null;
  let offset: number | null = null;
  if (kw("LIMIT")) { p++; const v = literal(); if (typeof v !== "number" || v < 0) throw new SoqlError("MALFORMED_QUERY", "LIMIT must be a non-negative integer"); limit = v; }
  if (kw("OFFSET")) { p++; const v = literal(); if (typeof v !== "number" || v < 0) throw new SoqlError("MALFORMED_QUERY", "OFFSET must be a non-negative integer"); if (v > 2000) throw new SoqlError("NUMBER_OUTSIDE_VALID_RANGE", "Maximum SOQL offset allowed is 2000"); offset = v; }
  if (p < toks.length) throw new SoqlError("MALFORMED_QUERY", `unexpected token: '${toks[p]!.v}'`);
  return { fields, object, where, orderBy, limit, offset };
}

/** Field reader supplied by the org: resolves a (possibly dotted) path on a record, case-insensitively. */
export type Resolver = (record: Record<string, unknown>, path: string) => unknown;

export function evaluate(e: Expr, rec: Record<string, unknown>, get: Resolver): boolean {
  switch (e.op) {
    case "and": return evaluate(e.left, rec, get) && evaluate(e.right, rec, get);
    case "or": return evaluate(e.left, rec, get) || evaluate(e.right, rec, get);
    case "not": return !evaluate(e.expr, rec, get);
    case "in": {
      const v = get(rec, e.field);
      const hit = e.values.some((x) => equals(v, x));
      return e.negate ? !hit : hit;
    }
    case "cmp": {
      const v = get(rec, e.field);
      if (e.cmp === "=") return equals(v, e.value);
      if (e.cmp === "!=") return !equals(v, e.value);
      if (e.cmp === "like") return typeof v === "string" && typeof e.value === "string" && likeToRegex(e.value).test(v);
      if (v === null || v === undefined || e.value === null) return false;
      const c = compare(v, e.value);
      return e.cmp === "<" ? c < 0 : e.cmp === "<=" ? c <= 0 : e.cmp === ">" ? c > 0 : c >= 0;
    }
  }
}

/** Marks an id value so equality is exact (ids are case-sensitive in their 15-character form). */
export const ID_TOKEN = "\u0000id:";

function equals(a: unknown, b: Literal): boolean {
  if (b === null) return a === null || a === undefined;
  if (typeof a === "string" && typeof b === "string" && (a.startsWith(ID_TOKEN) || b.startsWith(ID_TOKEN))) return a === b;
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

export function compare(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const da = asDate(a);
  const db = asDate(b);
  if (da !== null && db !== null) return da - db;
  return String(a).localeCompare(String(b));
}

function asDate(v: unknown): number | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(v)) return null;
  const t = Date.parse(v.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(t) ? null : t;
}

/** SOQL LIKE: % is any run, _ is one character, case-insensitive. */
function likeToRegex(pattern: string): RegExp {
  let re = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\" && (pattern[i + 1] === "%" || pattern[i + 1] === "_")) { re += "\\" + pattern[++i]; continue; }
    if (c === "%") re += ".*";
    else if (c === "_") re += ".";
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "is");
}

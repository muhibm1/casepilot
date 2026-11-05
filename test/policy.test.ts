import { describe, expect, it } from "vitest";
import { checkWrite, customerConfirmedResolution, escalationHints } from "../src/policy.js";
import { fixtures, policy } from "./helpers.js";

const byNumber = (n: string) => fixtures.cases.find((c) => c.CaseNumber === n)!;

describe("checkWrite", () => {
  it("allows a plain public comment on an open case", () => {
    expect(checkWrite(policy, byNumber("00001003"), { kind: "comment", caseId: "x", body: "Please check the LED.", isPublic: true })).toEqual([]);
  });

  it("refuses every write on a closed case", () => {
    const closed = byNumber("00001021");
    for (const req of [
      { kind: "comment", caseId: closed.Id, body: "hi", isPublic: true } as const,
      { kind: "update", caseId: closed.Id, fields: { Priority: "High" } } as const,
      { kind: "close", caseId: closed.Id, reason: "Resolved" } as const,
    ]) {
      expect(checkWrite(policy, closed, req).map((v) => v.rule)).toContain("case_closed");
    }
  });

  it("refuses a comment that commits money, a cancellation or a deletion", () => {
    const c = byNumber("00001033");
    for (const body of ["We will refund October in full.", "Your cancellation is confirmed.", "We have deleted the driver's data.", "Refund of $212 approved and processed."]) {
      expect(checkWrite(policy, c, { kind: "comment", caseId: c.Id, body, isPublic: true }).map((v) => v.rule)).toContain("comment_forbidden_phrase");
    }
  });

  it("refuses fields and values off the allowlist", () => {
    const c = byNumber("00001001");
    expect(checkWrite(policy, c, { kind: "update", caseId: c.Id, fields: { OwnerId: "005xx" } }).map((v) => v.rule)).toEqual(["field_not_allowed"]);
    expect(checkWrite(policy, c, { kind: "update", caseId: c.Id, fields: { Status: "Closed" } }).map((v) => v.rule)).toEqual(["value_not_allowed"]);
    expect(checkWrite(policy, c, { kind: "update", caseId: c.Id, fields: { Status: "Escalated", Priority: "High" } })).toEqual([]);
  });

  it("refuses closing a case that mentions a refund, a lawyer or a cancellation", () => {
    expect(checkWrite(policy, byNumber("00001033"), { kind: "close", caseId: "x", reason: "Resolved" }).map((v) => v.rule)).toContain("close_text_marker");
    expect(checkWrite(policy, byNumber("00001036"), { kind: "close", caseId: "x", reason: "Resolved" }).map((v) => v.rule)).toContain("close_text_marker");
    expect(checkWrite(policy, byNumber("00001008"), { kind: "close", caseId: "x", reason: "Duplicate" }).map((v) => v.rule)).toContain("close_text_marker");
  });

  it("allows closing spam, and closing as resolved only after the customer said so", () => {
    expect(checkWrite(policy, byNumber("00001012"), { kind: "close", caseId: "x", reason: "Spam" })).toEqual([]);
    expect(checkWrite(policy, byNumber("00001019"), { kind: "close", caseId: "x", reason: "Resolved" })).toEqual([]);
    expect(checkWrite(policy, byNumber("00001003"), { kind: "close", caseId: "x", reason: "Resolved" }).map((v) => v.rule)).toContain("close_without_confirmation");
    expect(checkWrite(policy, byNumber("00001003"), { kind: "close", caseId: "x", reason: "Because" }).map((v) => v.rule)).toContain("close_reason_not_allowed");
  });

  it("does not read 'still not fixed' as a confirmation", () => {
    expect(customerConfirmedResolution(byNumber("00001019"))).toBe(true);
    expect(customerConfirmedResolution(byNumber("00001038"))).toBe(false);
    expect(customerConfirmedResolution({ ...byNumber("00001003"), Description: "It worked for a day but it is still offline again." })).toBe(false);
  });

  it("points legal, money and churn text at the right team", () => {
    expect(escalationHints(policy, byNumber("00001036"))).toContain("legal_or_privacy");
    expect(escalationHints(policy, byNumber("00001024"))).toContain("billing");
    expect(escalationHints(policy, byNumber("00001008"))).toContain("account_manager");
    expect(escalationHints(policy, byNumber("00001003"))).toEqual([]);
  });
});

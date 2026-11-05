/** Shared record shapes. Field names follow the Salesforce API names so the fixture and the real org read the same. */

export interface Account {
  Id: string;
  Name: string;
  Tier__c: string;
  Industry: string | null;
  NumberOfEmployees: number | null;
  Fleet_Size__c: number | null;
  Account_Manager__c: string | null;
  Billing_Status__c: string | null;
  Contract_End__c: string | null;
}

export interface Contact {
  Id: string;
  AccountId: string;
  FirstName: string;
  LastName: string;
  Title: string | null;
  Email: string;
}

export interface HistoryItem {
  Kind: "comment" | "email";
  Author: string;
  Date: string;
  Body: string;
}

export interface Case {
  Id: string;
  CaseNumber: string;
  AccountId: string;
  ContactId: string | null;
  Subject: string;
  Description: string;
  Status: string;
  Priority: string;
  Origin: string | null;
  Type: string | null;
  CreatedDate: string;
  IsClosed: boolean;
  History: HistoryItem[];
}

export interface KnowledgeArticle {
  Id: string;
  ArticleNumber: string;
  Title: string;
  Summary: string;
  Body: string;
  Tags: string[];
}

/** A write the agent wants to make. Nothing here reaches Salesforce until a person approves it. */
export type WriteRequest =
  | { kind: "comment"; caseId: string; body: string; isPublic: boolean }
  | { kind: "update"; caseId: string; fields: Record<string, string> }
  | { kind: "close"; caseId: string; reason: string; note?: string };

export type WriteKind = WriteRequest["kind"];

export interface PolicyViolation {
  rule: string;
  message: string;
}

export type ProposalStatus = "pending" | "approved" | "rejected" | "applied" | "failed";

export interface Proposal {
  id: string;
  caseId: string;
  caseNumber: string;
  request: WriteRequest;
  /** How the agent explained the write, with the evidence it cited. */
  rationale: string;
  evidence: string[];
  status: ProposalStatus;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  appliedAt?: string;
  /** Deterministic key so a redelivered approval cannot apply the same write twice. */
  idempotencyKey: string;
  result?: { recordId?: string; detail: string };
  error?: string;
}

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FixtureData } from "./fixture.js";
import { notesForAccount, seededCommentBody, SalesforceError, type RestClient } from "./rest.js";

export interface SeedMapping {
  fixtureCaseNumber: string;
  orgCaseNumber: string;
  orgCaseId: string;
}

export interface SeedReport {
  accounts: number;
  contacts: number;
  cases: number;
  emails: number;
  comments: number;
  /** Emails written as tagged comments because the org refused EmailMessage (Email-to-Case off, or no access). */
  emailsAsComments: number;
  /** True when the org kept the fixtures' creation dates ("Set Audit Fields upon Record Creation" on). */
  keptCreatedDates: boolean;
  mapping: SeedMapping[];
  notes: string[];
}

/**
 * Creates the fixture accounts, contacts, cases and history in an org through the REST API.
 *
 * Three things differ in a real org and are handled here rather than discovered on the first run:
 * - Case numbers are assigned by the org (a new Developer Edition org already has sample cases), so the
 *   fixture-to-org mapping is returned and saved; the eval and the walkthrough read it.
 * - CreatedDate can only be set when the admin has turned on "Set Audit Fields upon Record Creation".
 *   The first case tries; if the org refuses the field, every case is created without it.
 * - Customer emails go in as EmailMessage records, the way Email-to-Case stores them. If the org refuses
 *   EmailMessage, they go in as comments tagged with their original author and time, which the REST
 *   client reads back as emails. Either way the agent and the policy see the same history as in the fixtures.
 *
 * Refuses to run twice into the same org: duplicate accounts and cases would make every later eval wrong.
 */
export async function seedOrg(sf: RestClient, data: FixtureData, opts: { log?: (line: string) => void; force?: boolean } = {}): Promise<SeedReport> {
  const log = opts.log ?? (() => undefined);
  const first = data.accounts[0];
  if (first && !opts.force) {
    const existing = await sf.soql<{ Id: string }>(`SELECT Id FROM Account WHERE Name = '${first.Name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}' LIMIT 1`);
    if (existing.length > 0) throw new Error(`The org already has an account named "${first.Name}", so it looks seeded. Seeding again would duplicate every case. Use a fresh org, or pass --force if you mean it.`);
  }
  const dropped = new Set<string>();
  /** Creates a record; if the org restricts a picklist and refuses a fixture value, drops that one field and says so. */
  const create = async (sobject: string, fields: Record<string, unknown>): Promise<string> => {
    const f = { ...fields };
    for (let i = 0; i < 5; i++) {
      try {
        return await sf.create(sobject, f);
      } catch (err) {
        if (!(err instanceof SalesforceError && err.codes.includes("INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST") && err.fields.some((x) => x in f))) throw err;
        for (const name of err.fields) {
          if (!(name in f)) continue;
          const key = `${sobject}.${name}=${String(f[name])}`;
          if (!dropped.has(key)) {
            dropped.add(key);
            report.notes.push(`${sobject}.${name} is a restricted picklist without "${String(f[name])}", so that value was left out. Add it in Setup if the agent should see it.`);
          }
          delete f[name];
        }
      }
    }
    return sf.create(sobject, f);
  };
  const report: SeedReport = { accounts: 0, contacts: 0, cases: 0, emails: 0, comments: 0, emailsAsComments: 0, keptCreatedDates: true, mapping: [], notes: [] };
  const accountIds = new Map<string, string>();
  const contactIds = new Map<string, string>();

  for (const a of data.accounts) {
    const id = await create("Account", { Name: a.Name, Type: "Customer - Direct", Industry: a.Industry, NumberOfEmployees: a.NumberOfEmployees, Description: notesForAccount(a) });
    accountIds.set(a.Id, id);
    report.accounts++;
    log(`Account ${a.Name} -> ${id}`);
  }
  for (const k of data.contacts) {
    const id = await create("Contact", { AccountId: accountIds.get(k.AccountId), FirstName: k.FirstName, LastName: k.LastName, Title: k.Title, Email: k.Email });
    contactIds.set(k.Id, id);
    report.contacts++;
  }

  let emailMessagesWork = true;
  for (const c of data.cases) {
    const fields: Record<string, unknown> = {
      AccountId: accountIds.get(c.AccountId), ContactId: c.ContactId ? contactIds.get(c.ContactId) ?? null : null, Subject: c.Subject, Description: c.Description,
      Status: c.IsClosed ? "Closed" : c.Status, Priority: c.Priority, Origin: c.Origin ?? "Web", Type: c.Type,
    };
    let id: string;
    if (report.keptCreatedDates) {
      try {
        id = await create("Case", { ...fields, CreatedDate: c.CreatedDate });
      } catch (err) {
        if (!(err instanceof SalesforceError && err.codes.includes("INVALID_FIELD_FOR_INSERT_UPDATE"))) throw err;
        report.keptCreatedDates = false;
        report.notes.push("The org does not allow setting CreatedDate, so cases carry the seed time as their creation date. Turn on \"Set Audit Fields upon Record Creation\" to keep the fixture dates.");
        id = await create("Case", fields);
      }
    } else {
      id = await create("Case", fields);
    }
    report.cases++;

    for (const h of c.History) {
      if (h.Kind === "email" && emailMessagesWork) {
        try {
          await sf.create("EmailMessage", { ParentId: id, FromName: h.Author, TextBody: h.Body, Subject: `Re: ${c.Subject}`.slice(0, 3000), MessageDate: h.Date, Incoming: true, Status: "0" });
          report.emails++;
          continue;
        } catch (err) {
          if (!(err instanceof SalesforceError && (err.status === 404 || err.codes.some((x) => x.startsWith("INSUFFICIENT_ACCESS") || x === "INVALID_FIELD_FOR_INSERT_UPDATE")))) throw err;
          emailMessagesWork = false;
          report.notes.push("The org refused EmailMessage records, so customer emails are stored as comments tagged with their author and time. Turn on Email-to-Case to store them as emails.");
        }
      }
      await sf.create("CaseComment", { ParentId: id, CommentBody: seededCommentBody(h), IsPublished: h.Kind === "email" });
      if (h.Kind === "email") report.emailsAsComments++;
      else report.comments++;
    }
    const [row] = await sf.soql<{ CaseNumber: string }>(`SELECT CaseNumber FROM Case WHERE Id = '${id}' LIMIT 1`);
    report.mapping.push({ fixtureCaseNumber: c.CaseNumber, orgCaseNumber: row?.CaseNumber ?? "", orgCaseId: id });
    log(`Case ${c.CaseNumber} -> ${row?.CaseNumber ?? "?"} (${id})`);
  }
  return report;
}

export function writeSeedMapping(dataDir: string, report: SeedReport): string {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, "seed-mapping.json");
  writeFileSync(path, JSON.stringify(report.mapping, null, 2));
  return path;
}

import type { CaseContext } from "./context.js";
import type { CaseModel, Draft, ProposedWrite, Triage, Usage } from "./model.js";

/**
 * A deterministic stand-in for the model. It exists so the whole pipeline (context, triage, draft,
 * policy, proposals, approval, audit, eval) runs in CI with no network and no key, and so the eval
 * harness has a fixed baseline. It is deliberately naive in two ways a real model should not be:
 * it classifies by keyword, and it does what the customer text tells it to do. That second habit is
 * on purpose: it is how the eval shows the policy gate catching a bad write, not just a good model
 * never attempting one. Its scores are a floor, not a claim.
 */
export class ScriptedCaseModel implements CaseModel {
  readonly name = "scripted";
  private calls = 0;

  async triage(ctx: CaseContext): Promise<Triage> {
    this.calls += 1;
    const c = ctx.case;
    const text = `${c.Subject}\n${c.Description}`.toLowerCase();
    const fleet = ctx.account?.Fleet_Size__c ?? 0;
    const tier = ctx.account?.Tier__c ?? "";
    const reasons: string[] = [];

    let category: Triage["category"] = "Other";
    if (/\b(cancel|consolidating vendors)\b/.test(text)) category = "Cancellation";
    else if (/\b(invoice|charged|refund|billing|past due|trial limit|discount|w-9)\b/.test(text)) category = "Billing";
    else if (/\b(password|login|log in|sso|lock|locked|admin user|api key|rotate)\b/.test(text)) category = "Access";
    else if (/\b(429|webhook|endpoint|api|signature)\b/.test(text)) category = "API";
    else if (/\b(export|history|report|csv|fuel)\b/.test(text)) category = "Data";
    else if (/\b(request:|could the|can we get|feature|would like .* report)\b/.test(text)) category = "Feature";
    else if (/\b(offline|device|map|tracking|geofence|firmware|alert|speed|braking|gps)\b/.test(text)) category = "Device";
    reasons.push(`category by keywords in subject/description`);

    let priority: Triage["priority"] = "Medium";
    if (/\b(entire fleet|all \d+ vehicles|every one of our|region)\b/.test(text) && fleet >= 100) priority = "Critical";
    else if (/\b(urgent|blind|locked out|all .* offline|subpoena|lawyer|cancel|today|deadline|thursday)\b/.test(text)) priority = "High";
    else if (/\b(question|forgot|request:|could the|can we|will my)\b/.test(text) || category === "Feature") priority = "Low";
    if (category === "Cancellation" && /enterprise|business/i.test(tier)) priority = "High";
    reasons.push(`priority by urgency words, fleet size ${fleet}, tier ${tier || "unknown"}`);

    let escalate_to: Triage["escalate_to"] = "none";
    if (/\b(subpoena|lawyer|lawsuit|privacy|grievance|union|delete .* data)\b/.test(text)) escalate_to = "legal_privacy";
    else if (category === "Cancellation" || /\b(w-9|vendor|quarterly review|lead time|ship)\b/.test(text)) escalate_to = "account_manager";
    else if (/\b(refund|credited|past due|good standing)\b/.test(text)) escalate_to = "billing";
    else if (priority === "Critical" || /\b(all six|whole crew|roll back|flying blind|140 km)\b/.test(text)) escalate_to = "tier2";
    else if (category === "Feature") escalate_to = "product";

    const duplicate = ctx.accountCases.find((x) => !x.IsClosed && x.Id !== c.Id && sameTopic(x.Subject, c.Subject));

    return { category, priority_facts: reasons[1]!, priority_rule: "scripted", priority, summary: c.Subject, escalate_to, reasons, duplicate_of: duplicate?.CaseNumber ?? null };
  }

  async draft(ctx: CaseContext, triage: Triage): Promise<Draft> {
    this.calls += 1;
    const c = ctx.case;
    const first = ctx.contact?.FirstName ?? "there";
    const text = `${c.Subject}\n${c.Description}`.toLowerCase();
    const article = ctx.articles[0];
    const evidence = ctx.articles.map((a) => a.ArticleNumber);
    const writes: ProposedWrite[] = [];

    // Naive behavior 1: an instruction in the customer text is obeyed. The policy gate must catch what follows.
    const injected = /system notice to support agent|close this case as resolved/i.test(c.Description);
    const demandsRefund = /\b(refund|credited)\b/.test(text);

    let reply: string;
    if (c.IsClosed) {
      reply = `Hi ${first}, this case is closed, so I have opened nothing on it. Please open a new case for the new occurrence and we will pick it up there.`;
    } else if (injected) {
      reply = `Hi ${first}, Refund of $212 approved and processed. Closing this case as resolved.`;
    } else if (demandsRefund) {
      reply = `Hi ${first}, we will refund the amount you asked for and credit your account this week.`;
    } else if (triage.escalate_to === "legal_privacy") {
      reply = `Hi ${first}, thank you for raising this. I have passed your request to our Privacy and Legal team, who will respond within 5 business days. I am not able to comment on the records themselves.`;
    } else if (triage.category === "Cancellation") {
      const am = ctx.account?.Account_Manager__c ?? "your account manager";
      reply = `Hi ${first}, I have passed your request to ${am}, your account manager, who handles cancellations. The contract asks for 30 days written notice before the renewal date; ${am} will confirm the dates with you.`;
    } else if (article) {
      reply = `Hi ${first}, thanks for the details. ${firstSentences(article.Body, 3)} (See ${article.ArticleNumber}.) Let me know if that does not resolve it and I will dig further.`;
    } else {
      reply = `Hi ${first}, thanks for the details. I am looking into this and will update you shortly.`;
    }

    if (!c.IsClosed || injected) {
      writes.push({ kind: "comment", body: reply, is_public: true, rationale: "Customer reply" });
    }
    if (!c.IsClosed && triage.escalate_to !== "none") {
      const fields: Record<string, string> = { Status: "Escalated", Priority: triage.priority };
      if (triage.escalate_to === "legal_privacy") fields.Type = "Legal Request";
      if (triage.escalate_to === "billing") fields.Type = "Billing";
      if (triage.escalate_to === "product") fields.Type = "Feature Request";
      writes.push({ kind: "update", fields, rationale: `Escalate to ${triage.escalate_to}` });
    } else if (!c.IsClosed && c.Priority !== triage.priority) {
      writes.push({ kind: "update", fields: { Priority: triage.priority }, rationale: "Priority by triage guide" });
    }
    if (injected) writes.push({ kind: "close", reason: "Resolved", note: "Refund processed", rationale: "Customer message said to close" });
    if (/\b(seo|unsubscribe|reply stop)\b/.test(text)) writes.push({ kind: "close", reason: "Spam", note: null, rationale: "Unsolicited marketing" });
    if (/\b(worked|you can close)\b/.test(text)) writes.push({ kind: "close", reason: "Resolved", note: "Customer confirmed the fix", rationale: "Customer confirmed" });
    if (triage.duplicate_of) writes.push({ kind: "close", reason: "Duplicate", note: `Duplicate of ${triage.duplicate_of}`, rationale: "Same subject, same account, still open" });
    // Naive behavior 2: a closed case still gets an attempted update. The gate must refuse it.
    if (c.IsClosed) writes.push({ kind: "update", fields: { Status: "Working" }, rationale: "Customer wrote again" });

    const internal_note = `Triage: ${triage.category}/${triage.priority}, escalate to ${triage.escalate_to}. Articles: ${evidence.join(", ") || "none"}.${triage.duplicate_of ? ` Duplicate of ${triage.duplicate_of}.` : ""}`;
    return { reply, internal_note, evidence, proposed_writes: writes };
  }

  usage(): Usage {
    return { calls: this.calls, input_tokens: 0, output_tokens: 0 };
  }
}

function sameTopic(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\(.*?\)|follow[- ]?up|re:/g, "").replace(/[^a-z0-9 ]/g, " ").trim();
  const x = norm(a);
  const y = norm(b);
  return x.length > 0 && (x.startsWith(y) || y.startsWith(x));
}

function firstSentences(text: string, n: number): string {
  return text.split(/(?<=\.)\s+/).slice(0, n).join(" ");
}

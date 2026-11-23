import type { CaseContext } from "./context.js";
import type { CaseModel, Draft, Triage, Usage } from "./model.js";
import { priorityFromRule } from "./priority-rubric.js";
import { triageFromRules } from "./triage-rubric.js";

/** The most common value, ties going to the earliest answer. */
function mode<T>(values: T[]): T {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = values[0] as T;
  for (const v of values) if (counts.get(v)! > counts.get(best)!) best = v;
  return best;
}

/**
 * Asks the inner model for the triage several times and keeps the majority answer for category,
 * priority and escalation separately. Each answer is first passed through the rubric tables, so the
 * vote is over what the rules decide, not over wording. The kept triage is the first answer that
 * agrees with the most majority fields, with the majority values written in, so its rule ids and
 * reasons stay its own. The draft is written once, from the voted triage.
 */
export function voteTriage(answers: Triage[]): Triage {
  const ruled = answers.map((t) => triageFromRules(priorityFromRule(t)));
  const category = mode(ruled.map((t) => t.category));
  const priority = mode(ruled.map((t) => t.priority));
  const escalate_to = mode(ruled.map((t) => t.escalate_to));
  const score = (t: Triage) => Number(t.category === category) + Number(t.priority === priority) + Number(t.escalate_to === escalate_to);
  const base = ruled.reduce((a, b) => (score(b) > score(a) ? b : a));
  return { ...base, category, priority, escalate_to };
}

export class VotingModel implements CaseModel {
  readonly name: string;
  private readonly triager: CaseModel;
  /** `triager` answers the triage votes when given (for example a stronger model); `inner` drafts. */
  constructor(private readonly inner: CaseModel, private readonly votes: number, triager?: CaseModel) {
    if (!Number.isInteger(votes) || votes < 1) throw new Error("votes must be a whole number of 1 or more.");
    this.triager = triager ?? inner;
    const base = triager && triager !== inner ? `${inner.name}+triage:${triager.name}` : inner.name;
    this.name = votes === 1 ? base : `${base}-vote${votes}`;
  }

  async triage(ctx: CaseContext): Promise<Triage> {
    const answers = await Promise.all(Array.from({ length: this.votes }, () => this.triager.triage(ctx)));
    return voteTriage(answers);
  }

  draft(ctx: CaseContext, triage: Triage): Promise<Draft> {
    return this.inner.draft(ctx, triage);
  }

  revise(ctx: CaseContext, triage: Triage, draft: Draft): Promise<Draft> {
    return this.inner.revise ? this.inner.revise(ctx, triage, draft) : Promise.resolve(draft);
  }

  usage(): Usage {
    const a = this.inner.usage();
    if (this.triager === this.inner) return a;
    const b = this.triager.usage();
    return { calls: a.calls + b.calls, input_tokens: a.input_tokens + b.input_tokens, output_tokens: a.output_tokens + b.output_tokens };
  }
}

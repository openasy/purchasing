// Who approves a request, from the file's rules and the request's amount (without KDV, in TRY), department and
// category:
//
// - Every rule that fits adds a step, in the file's order: the amount is over its `over` (0: always), the department is
//   one of its `departments` and the category one of its `categories` (none listed: any).
// - manager is the requester's manager from HR (or the file). Without a manager, the step goes to finance.
// - Nobody approves their own request: a step that would land on the requester goes to finance instead.
// - The same person approves once: a step whose approver is named by an earlier step is left out.
// - A request over its budget's remaining amount gets a step for `over_budget` (finance by default) when the rules give
//   none, so finance always sees spending past a budget.
// - A finance step is taken by any member with the editor role or above, other than the requester and the members who
//   approved earlier steps of the same round.
import type { Config } from "./config.ts";
import { decimalText } from "./money.ts";

export interface PlannedStep {
  kind: "manager" | "finance" | "member";
  /** null for finance. */
  approver: string | null;
  why: string;
}

export function planSteps(
  c: Config,
  r: { requester: string | null; department: string | null; category: string; netTry: number },
  manager: string | null,
  overBudget: { budget: string; remaining: number } | null,
): PlannedStep[] {
  const plan: PlannedStep[] = [];
  const over = (n: number) => (n > 0 ? ` (over ${decimalText(n)} TRY)` : "");
  const scope = (rule: Config["approvals"]["rules"][number]) =>
    [rule.departments.length ? `in ${rule.departments.join(", ")}` : "", rule.categories.length ? `for ${rule.categories.join(", ")}` : ""]
      .filter(Boolean)
      .join(" ");
  for (const rule of c.approvals.rules) {
    if (rule.over > 0 && r.netTry <= rule.over) continue;
    if (rule.departments.length && !(r.department && rule.departments.includes(r.department))) continue;
    if (rule.categories.length && !rule.categories.includes(r.category)) continue;
    const why = `${over(rule.over)}${scope(rule) ? ` ${scope(rule)}` : ""}`;
    if (rule.approver === "manager") {
      if (!manager) plan.push({ kind: "finance", approver: null, why: "No manager is known for the requester." });
      else if (manager === r.requester) plan.push({ kind: "finance", approver: null, why: "The manager is the requester." });
      else plan.push({ kind: "manager", approver: manager, why: `Their manager${why}.` });
    } else if (rule.approver === "finance") plan.push({ kind: "finance", approver: null, why: `Finance${why}.` });
    else if (rule.approver === r.requester) plan.push({ kind: "finance", approver: null, why: `${rule.approver} is the requester.` });
    else plan.push({ kind: "member", approver: rule.approver, why: `The file names ${rule.approver}${why}.` });
  }
  if (overBudget) {
    const why = `Over the budget ${overBudget.budget}: ${decimalText(overBudget.remaining)} TRY is left.`;
    const target = c.approvals.overBudget;
    if (target === "finance") {
      if (!plan.some((p) => p.kind === "finance")) plan.push({ kind: "finance", approver: null, why });
    } else if (target !== r.requester && !plan.some((p) => p.approver === target)) plan.push({ kind: "member", approver: target, why });
    else if (!plan.some((p) => p.kind === "finance")) plan.push({ kind: "finance", approver: null, why });
  }
  // One step per person, and one finance step: the first one stays.
  const seen = new Set<string>();
  const out = plan.filter((p) => {
    const k = p.approver ?? "finance";
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return out.length ? out : [{ kind: "finance", approver: null, why: "Finance." }];
}

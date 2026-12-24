// decideApproval holds the decision order of tool approval as a pure function, and the order is the same in every
// mode. A tool the model was not offered is refused. The site's rules come next, and the first one that matches
// settles the call, so `deny` holds even in Trust and `ask` shows a card even in Auto. A kind of call the visitor
// approved for the conversation runs next. A tool its server annotated `readOnlyHint` runs after that, unless the
// model said the call changes data (readOnlyClaim.ts), and such a call shows a card in every mode. That step needs a
// label the model can contradict, so a tool whose own input schema names `aiconnect_changes_data` skips it. The mode
// settles what is left. A stronger effect, such as a second factor, takes its place in `EFFECT_VERDICTS` and keeps
// this order.

import type { ToolCall, ToolDefinition } from '../types.ts';
import type {
  ApprovalDecision, ApprovalEffect, ApprovalMode, ApprovalPolicy, ApprovalRule,
} from './approvalPolicy.ts';
import { checkedReadOnly } from './readOnlyClaim.ts';

export interface ApprovalQuestion {
  call: ToolCall;
  // `tool` is the definition of the tool the model was offered under the call's name, or undefined when the model
  // was offered none.
  tool: ToolDefinition | undefined;
  policy: ApprovalPolicy;
  // `approvedKinds` holds the tools the visitor approved for the rest of the conversation.
  approvedKinds: ReadonlySet<string>;
  // `changesData` is true when the model said this call to a tool labelled read only changes data.
  changesData?: boolean;
}

type SingleEffect = Extract<ApprovalEffect, string>;

const EFFECT_VERDICTS: Record<SingleEffect, ApprovalDecision['verdict']> = {
  allow: 'run',
  ask: 'ask',
  deny: 'deny',
  verify: 'verify',
  cosign: 'cosign',
};

function verdictOfEffect(effect: ApprovalEffect): ApprovalDecision['verdict'] {
  return typeof effect === 'string' ? EFFECT_VERDICTS[effect] : 'verifyAndCosign';
}

const MODE_VERDICTS: Record<ApprovalMode, ApprovalDecision['verdict']> = {
  ask: 'ask',
  auto: 'classify',
  trust: 'run',
};

const escaped = (text: string): string => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

// namesTool tells whether a rule's `tool` names this tool. A rule names a tool by its name, by a name in which `*`
// stands for any characters, or by a regular expression.
export function namesTool(pattern: string | RegExp, name: string): boolean {
  // A pattern with the global or sticky flag keeps its position between tests, so it is read without them.
  if (pattern instanceof RegExp) {
    return new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, '')).test(name);
  }
  if (!pattern.includes('*')) {
    return pattern === name;
  }
  return new RegExp(`^${pattern.split('*').map(escaped).join('.*')}$`).test(name);
}

// A `when` is read fail closed. A rule that lets a call through matches only when its predicate returns exactly true,
// and a rule that holds a call back matches unless its predicate returns exactly false, so a predicate that throws or
// returns anything else, such as `1`, `'yes'`, `{}`, `undefined` or `null`, asks more.
function argumentsMatch(rule: ApprovalRule, args: Record<string, unknown>): boolean {
  if (!rule.when) {
    return true;
  }
  const letsThrough = rule.effect === 'allow';
  try {
    const answer: unknown = rule.when(args);
    return letsThrough ? answer === true : answer !== false;
  } catch {
    return !letsThrough;
  }
}

export function matchingRule(rules: ApprovalRule[] | undefined, call: ToolCall): ApprovalRule | undefined {
  return rules?.find((rule) => namesTool(rule.tool, call.name) && argumentsMatch(rule, call.arguments));
}

export function decideApproval({ call, tool, policy, approvedKinds, changesData }: ApprovalQuestion):
  ApprovalDecision {
  if (!tool) {
    return { verdict: 'deny', reason: 'notOffered' };
  }
  const rule = matchingRule(policy.rules, call);
  if (rule) {
    return { verdict: verdictOfEffect(rule.effect), reason: 'rule' };
  }
  if (approvedKinds.has(call.name)) {
    return { verdict: 'run', reason: 'kind' };
  }
  if (checkedReadOnly(tool)) {
    return changesData ? { verdict: 'ask', reason: 'readOnlyClaim' } : { verdict: 'run', reason: 'readOnly' };
  }
  return { verdict: MODE_VERDICTS[policy.mode ?? 'ask'], reason: 'mode' };
}

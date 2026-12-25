// The approval gate the conversation loop runs between refusing a call it cannot run and running it. It takes the
// decision of the pure decision order and carries it out: a card the visitor answers within the policy's delay, the
// Auto classifier, the visitor's second factor, the second person, or a refusal. A call that does not run gives the
// model a tool error that says why, so the model can explain it to the visitor or take another way, and a call handed
// to a second person gives it the name of the person it waits for. A call the factor confirmed runs with the approval
// token the site's server issued, and the card's delay covers the factor too. Stop rejects a card that waits, and the
// conversation ends: a stopped run starts no factor check and sends no request for a second person, and withdraws a
// request for a second person that the site answers after Stop.

import { eitherSignal } from '../eitherSignal.ts';
import { toolError } from '../toolError.ts';
import type { ChatMessage, ProviderSession, ToolCall, ToolDefinition } from '../types.ts';
import { untilStopped } from '../untilStopped.ts';
import { DEFAULT_APPROVAL_TIMEOUT_MS, readApprovalAnswer } from './approvalPolicy.ts';
import type {
  ApprovalAnswer, ApprovalPolicy, ApprovalRequest, ApprovalStatus, ApprovalUpdate,
} from './approvalPolicy.ts';
import { createApprovalMemory, noteApproval, noteBlock } from './approvalMemory.ts';
import type { ApprovalMemory } from './approvalMemory.ts';
import { classifierInput, classifyCall } from './classifier.ts';
import { decideApproval } from './decideApproval.ts';
import {
  cosignTicketOf, DEFAULT_COSIGN_TIMEOUT_MS, NO_COSIGN, NO_FACTOR, UNSENT_COSIGN, waitingForApproval, withdrawDropped,
} from './secondFactor.ts';
import type { SecondFactorPolicy, VerifyRequest } from './secondFactor.ts';

// What a conversation with approval takes. `ask` shows the card and resolves with the visitor's answer; the gate
// enforces the delay and Stop, so a card left open is no concern of the interface, and runs the call only on an answer
// the card offered, so an `ask` that rejects or resolves with anything else declines it. `onUpdate` tells the interface
// how a call that did not simply run was settled, with the tool it calls; the model's text after a declined, expired
// or blocked call opens a paragraph, as after a call that ran. The memory is the conversation's: a chat
// keeps one from question to question, and a run without it starts a fresh one.
export interface ConversationApproval {
  policy: ApprovalPolicy;
  ask: (request: ApprovalRequest) => Promise<ApprovalAnswer>;
  onUpdate?: (call: ToolCall, update: SettledUpdate, tool: ToolDefinition) => void;
  memory?: ApprovalMemory;
  // The session the Auto classifier asks, the run's own session when left out. An agent whose session adds its
  // thread to each request, saves each request as a step or streams each answer to the screen passes a plain one,
  // so the classifier's request reads its own instructions first and its JSON verdict stays out of the thread and
  // off the screen. Claude Code's auto mode also sends its classifier a separate request.
  classifier?: ProviderSession;
}

// An update once the call is settled: a card that waits is the business of `ask`.
export type SettledUpdate = ApprovalUpdate & { status: Exclude<ApprovalStatus, 'pending'> };

export interface GateContext {
  approval: ConversationApproval;
  memory: ApprovalMemory;
  // The session the Auto classifier asks: `approval.classifier`, or the run's own session.
  classifier: ProviderSession;
  // The conversation so far as the site gave it and as the run added to it, without the SDK's approval instructions.
  messages: ChatMessage[];
  offered: ToolDefinition[];
  signal?: AbortSignal;
}

const MINUTE = 60_000;
// Node.js and browsers keep a `setTimeout` delay in a 32-bit signed integer; any larger value overflows to 1 ms.
const MAX_TIMER_MS = 2_147_483_647;

export const DENIED = toolError('this site does not allow this action, so it did not run');
export const DECLINED = toolError(
  'the visitor declined this action, so it did not run. Call it again only if the visitor asks you to.',
);

export function expired(timeoutMs: number): string {
  const minutes = Math.max(1, Math.round(timeoutMs / MINUTE));
  const delay = `${minutes} minute${minutes === 1 ? '' : 's'}`;
  return toolError(`the visitor did not answer the approval card within ${delay}, so the action did not run. Call it `
    + 'again only if the visitor asks you to.');
}

export function blocked(reason: string): string {
  return toolError(`a safety check blocked this action, so it did not run. ${reason} Take another way, or ask the `
    + 'visitor to confirm exactly this action.');
}

// The conversation's memory of its approvals: the one the site keeps, or a fresh one for a run alone.
export function memoryOf(approval: ConversationApproval): ApprovalMemory {
  return approval.memory ?? createApprovalMemory();
}

// The policy as it applies now: Auto runs as Ask once the classifier blocked too often.
function policyNow({ policy }: ConversationApproval, memory: ApprovalMemory): ApprovalPolicy {
  return policy.mode === 'auto' && memory.fellBack ? { ...policy, mode: 'ask' } : policy;
}

// What a wait resolves to once its delay passed. A symbol, so no answer of the visitor or token of the site equals it.
const EXPIRED = Symbol('expired');

// Resolves to `EXPIRED` after `delayMs`, chaining timers when the delay exceeds `MAX_TIMER_MS`.
function scheduleExpiry(delayMs: number): { promise: Promise<typeof EXPIRED>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  let remaining = delayMs;

  const promise = new Promise<typeof EXPIRED>((resolve) => {
    const step = () => {
      if (cancelled) {
        return;
      }
      const chunk = Math.min(remaining, MAX_TIMER_MS);
      remaining -= chunk;
      timer = setTimeout(() => {
        if (cancelled) {
          return;
        }
        if (remaining > 0) {
          step();
          return;
        }
        resolve(EXPIRED);
      }, chunk);
    };
    step();
  });

  const cancel = () => {
    cancelled = true;
    clearTimeout(timer);
  };

  return { promise, cancel };
}

// The visitor's answer or the site's, `EXPIRED` once the delay passes, or Stop's reason as soon as the visitor stops.
// A card whose delay is Infinity waits with no timer; checkApprovalPolicy refuses a delay that is not above 0.
async function answerWithin<T>(
  answer: Promise<T>, timeoutMs: number, signal?: AbortSignal,
): Promise<T | typeof EXPIRED> {
  if (signal?.aborted || timeoutMs === Infinity) {
    return untilStopped(answer, signal);
  }
  const expiry = scheduleExpiry(timeoutMs);
  try {
    return await untilStopped(Promise.race([answer, expiry.promise]), signal);
  } finally {
    expiry.cancel();
  }
}

// The visitor's answer on a card as the gate counts it (readApprovalAnswer), or `EXPIRED` once the delay passes. An
// `ask` that throws or rejects counts as declined, as any answer the card did not offer does, and Stop still ends the
// conversation.
async function cardAnswer(context: GateContext, request: ApprovalRequest,
  timeoutMs: number): Promise<ApprovalAnswer | typeof EXPIRED> {
  const { approval, signal } = context;
  try {
    const answer: unknown = await answerWithin((async () => approval.ask(request))(), timeoutMs, signal);
    return answer === EXPIRED ? EXPIRED : readApprovalAnswer(request, answer);
  } catch {
    signal?.throwIfAborted();
    return 'decline';
  }
}

async function askVisitor(context: GateContext, request: ApprovalRequest): Promise<string | null> {
  const { approval, memory } = context;
  const timeoutMs = approval.policy.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
  const answer = await cardAnswer(context, request, timeoutMs);
  if (answer === EXPIRED) {
    approval.onUpdate?.(request.call, { status: 'expired' }, request.tool);
    return expired(timeoutMs);
  }
  if (answer === 'decline') {
    approval.onUpdate?.(request.call, { status: 'declined' }, request.tool);
    return DECLINED;
  }
  if (answer === 'approveKind') {
    memory.approvedKinds.add(request.call.name);
  }
  noteApproval(memory);
  approval.onUpdate?.(request.call, { status: 'approved' }, request.tool);
  return null;
}

async function classify(context: GateContext, call: ToolCall, tool: ToolDefinition): Promise<string | null> {
  const input = classifierInput(context.messages, context.offered, call, tool);
  const verdict = await classifyCall(context.classifier, input, context.signal);
  if (verdict.allow) {
    noteApproval(context.memory);
    return null;
  }
  noteBlock(context.memory);
  context.approval.onUpdate?.(call, { status: 'blocked', reason: verdict.reason }, tool);
  return blocked(verdict.reason);
}

// What the gate settles for a call: the content the model reads in place of its run, or the run, with the approval
// token of a call the visitor's factor confirmed. `turnedDown` marks a card the visitor declined or let expire, and
// not a factor that failed, since the visitor meant to approve that call.
export type GateOutcome = { refusal: string; turnedDown?: true } | { approvalToken?: string };

const RUN: GateOutcome = {};
const outcomeOf = (refusal: string | null): GateOutcome => (refusal === null ? RUN : { refusal });

// The site's check of the factor, within what is left of the card's delay: the token its server issued, or the
// reason the call was declined. The signal the site receives aborts when the delay ends, so a passkey prompt left
// open closes, and when the visitor stops. A factor that did not settle in time, a failed factor and anything but a
// non empty token count as declined, since the call would have no token to run with.
type FactorCheck = { token: string } | { declined: string | undefined };

async function checkFactor(context: GateContext, verifyAction: NonNullable<SecondFactorPolicy['verifyAction']>,
  request: Omit<VerifyRequest, 'signal'>, deadline: number): Promise<FactorCheck> {
  context.signal?.throwIfAborted();
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    return { declined: undefined };
  }
  const ended = new AbortController();
  const signal = eitherSignal(context.signal, ended.signal);
  try {
    const token: unknown = await answerWithin(verifyAction({ ...request, signal }), remainingMs, context.signal);
    if (token === EXPIRED) {
      ended.abort(new DOMException('The approval card\'s delay ended.', 'TimeoutError'));
    }
    return typeof token === 'string' && token !== '' ? { token } : { declined: undefined };
  } catch (error) {
    context.signal?.throwIfAborted();
    return { declined: error instanceof Error ? error.message : undefined };
  }
}

// The card at the factor's step, then the site's check of the factor, both within the card's delay. A declined card,
// a wrong code, a closed passkey prompt and a factor still open when the delay ends all count as declined; Stop ends
// the conversation.
async function verifyVisitor(context: GateContext, call: ToolCall, tool: ToolDefinition): Promise<GateOutcome> {
  const { approval, signal } = context;
  const { verifyAction, factor } = approval.policy;
  if (!verifyAction) {
    return { refusal: NO_FACTOR };
  }
  const timeoutMs = approval.policy.timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  const request: ApprovalRequest = { call, tool, reason: 'rule', fellBack: false, step: 'verify', factor, signal };
  const answer = await cardAnswer(context, request, timeoutMs);
  if (answer === EXPIRED) {
    approval.onUpdate?.(call, { status: 'expired' }, tool);
    return { refusal: expired(timeoutMs), turnedDown: true };
  }
  if (answer === 'decline') {
    approval.onUpdate?.(call, { status: 'declined' }, tool);
    return { refusal: DECLINED, turnedDown: true };
  }
  const code = typeof answer === 'object' ? answer.code : undefined;
  const checked = await checkFactor(context, verifyAction, { call, tool, code }, deadline);
  if ('declined' in checked) {
    approval.onUpdate?.(call, { status: 'declined', reason: checked.declined }, tool);
    return { refusal: DECLINED };
  }
  approval.onUpdate?.(call, { status: 'approved' }, tool);
  return { approvalToken: checked.token };
}

// Hands the call to the site for the second person. The model reads whom it waits for, and the interface follows the
// request until it is settled. A request that failed, or whose ticket has a shape the chat cannot follow, reads as not
// sent. Stop ends the conversation at once, and a ticket that comes back after it is withdrawn, so the second person
// cannot approve a call the visitor stopped.
async function askSecondPerson(context: GateContext, call: ToolCall, tool: ToolDefinition,
  approvalToken?: string): Promise<GateOutcome> {
  const { approval, signal } = context;
  const { policy } = approval;
  const { requestCosign, cosignTimeoutMs = DEFAULT_COSIGN_TIMEOUT_MS } = policy;
  if (!requestCosign) {
    return { refusal: NO_COSIGN };
  }
  signal?.throwIfAborted();
  const expiresAt = Date.now() + cosignTimeoutMs;
  const sent = (async () => requestCosign({ call, tool, expiresAt, approvalToken, signal }))();
  let asked: unknown;
  try {
    asked = await untilStopped(sent, signal);
  } catch {
    if (signal?.aborted) {
      sent.then((late) => withdrawDropped(policy, late, expiresAt), () => undefined);
    }
    signal?.throwIfAborted();
    return { refusal: UNSENT_COSIGN };
  }
  const ticket = cosignTicketOf(asked, expiresAt);
  if (!ticket) {
    withdrawDropped(policy, asked, expiresAt);
    return { refusal: UNSENT_COSIGN };
  }
  approval.onUpdate?.(call, { status: 'cosigning', ticket }, tool);
  return { refusal: waitingForApproval(ticket.approver) };
}

// The factor first, then the second person, who receives the visitor's token. The factor left the card approved, so a
// request for the second person that is not sent settles the card as declined, since the call did not run.
async function verifyThenCosign(context: GateContext, call: ToolCall, tool: ToolDefinition): Promise<GateOutcome> {
  const verified = await verifyVisitor(context, call, tool);
  if ('refusal' in verified) {
    return verified;
  }
  const asked = await askSecondPerson(context, call, tool, verified.approvalToken);
  if ('refusal' in asked && (asked.refusal === NO_COSIGN || asked.refusal === UNSENT_COSIGN)) {
    context.approval.onUpdate?.(call, { status: 'declined' }, tool);
  }
  return asked;
}

// What the gate settles for the call: its refusal, or its run. `changesData` is the model's word that a call to a tool
// labelled read only changes data (readOnlyClaim.ts).
export async function gateToolCall(context: GateContext, call: ToolCall, changesData = false): Promise<GateOutcome> {
  const { memory } = context;
  const tool = context.offered.find((definition) => definition.name === call.name);
  const policy = policyNow(context.approval, memory);
  const decision = decideApproval({ call, tool, policy, approvedKinds: memory.approvedKinds, changesData });
  if (!tool) {
    return { refusal: DENIED };
  }
  switch (decision.verdict) {
    case 'run':
      return RUN;
    case 'deny':
      return { refusal: DENIED };
    case 'classify':
      return outcomeOf(await classify(context, call, tool));
    case 'ask': {
      const reason = decision.reason === 'rule' || decision.reason === 'readOnlyClaim' ? decision.reason : 'mode';
      const fellBack = reason === 'mode' && memory.fellBack;
      const refusal = await askVisitor(context, { call, tool, reason, fellBack, signal: context.signal });
      return refusal === null ? RUN : { refusal, turnedDown: true };
    }
    case 'verify':
      return verifyVisitor(context, call, tool);
    case 'cosign':
      return askSecondPerson(context, call, tool);
    case 'verifyAndCosign':
      return verifyThenCosign(context, call, tool);
  }
}

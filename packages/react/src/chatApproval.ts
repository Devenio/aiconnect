// Tool approval in a chat: the conversation's memory of its approvals, and the approval a question's run takes, which
// writes each card and each settled call into the turn's tool activity. A card carries `decide` while it waits, and a
// call the Auto classifier blocked carries `allowAnyway` while it is the last turn's, so a site that draws its own
// interface renders both from the activity alone.

import type {
  ApprovalAnswer, ApprovalMemory, ApprovalRequest, ApprovalSetting, ApprovalStatus, ChatGuard, ConversationApproval,
  CosignTicket, SecondFactorKind, ToolCall, ToolDefinition,
} from '@tensorpass/aiconnect';
import { approvalPolicyOf } from '@tensorpass/aiconnect';
import type { ChatTurn, ToolActivity } from './useAiChat.ts';

// What the interface shows of a call's approval.
export interface ToolApproval {
  status: ApprovalStatus;
  // The classifier's reason, for a blocked call.
  reason?: string;
  // The tool's title, as its MCP server gives it, and none for a title that is empty or holds only spaces, so the card
  // names the tool.
  title?: string;
  // Whether the card offers to approve the tool for the rest of the conversation, which a site's `ask` rule forbids.
  offersKind?: boolean;
  // True on a card shown because Auto switched to Ask after too many blocks.
  fellBack?: boolean;
  // True on a card for a call the model said changes data although its tool is labelled read only.
  readOnlyClaim?: boolean;
  // `verify` for a card at the factor's step, with the factor it asks for, and true while the site checks the factor.
  step?: 'approve' | 'verify';
  factor?: SecondFactorKind;
  checking?: boolean;
  // The request the site holds for a second person, and the result of the call once that person approved it.
  ticket?: CosignTicket;
  result?: string;
}

export type UpdateTurn = (change: (turn: ChatTurn) => ChatTurn) => void;

// The turn with the call's activity changed, or added at the end of its tools when the turn has none for it yet. The
// activity of a call is the one with its id: each call of an answer gets an id that no other call of the conversation
// and no call the chat shows holds (runRecord.ts), so a call never takes the activity of another.
export function withActivity(turn: ChatTurn, call: ToolCall, change: (activity: ToolActivity) => ToolActivity,
  visible: boolean): ChatTurn {
  const known = turn.tools.some((activity) => activity.call.id === call.id);
  const tools = known
    ? turn.tools.map((activity) => (activity.call.id === call.id ? change(activity) : activity))
    : [...turn.tools, change({ call, result: null, visible, answerBefore: turn.answer.length })];
  return { ...turn, tools };
}

export interface RunApprovalOptions {
  setting: ApprovalSetting;
  memory: ApprovalMemory;
  guard: ChatGuard;
  updateTurn: UpdateTurn;
  // Runs the blocked call once, when the visitor allows it anyway from the last turn.
  allowAnyway: (call: ToolCall) => void;
  // Opens a paragraph for the text after a call that was settled without running.
  callShown: () => void;
  // Keeps a blocked call's block in the conversation with the classifier's reason, so Allow anyway continues it.
  keepBlock: (call: ToolCall, reason: string) => void;
}

// The title a card shows for the tool. A title that is empty or holds only spaces names no action, so the card names
// the tool as it does a tool with no title.
const titleOf = ({ title }: ToolDefinition): string | undefined => (title?.trim() ? title : undefined);

// The card of a call that waits for the visitor, which draws the call its `decide` settles.
function pendingCard(request: ApprovalRequest, decide: (answer: ApprovalAnswer) => void) {
  const { step = 'approve', factor } = request;
  return (activity: ToolActivity): ToolActivity => ({
    ...activity,
    call: request.call,
    approval: {
      status: 'pending', title: titleOf(request.tool), offersKind: request.reason === 'mode',
      fellBack: request.fellBack,
      ...(step === 'verify' ? { step, factor } : {}),
      ...(request.reason === 'readOnlyClaim' ? { readOnlyClaim: true } : {}),
    },
    decide,
  });
}

// Whether an answer at the factor's step confirms the card's factor: `verify` for a passkey, a `{ code }` holding text
// for a typed code. It only decides what the card shows while the site checks the factor; the gate in the core package
// decides whether the call runs, and reads every other answer as declined.
function confirmsFactor(request: ApprovalRequest, answer: unknown): boolean {
  if (request.step !== 'verify') {
    return false;
  }
  if (request.factor === 'passkey') {
    return answer === 'verify';
  }
  return request.factor === 'code' && typeof answer === 'object' && answer !== null
    && typeof (answer as { code?: unknown }).code === 'string';
}

// The answer of a card at the factor's step that confirms its factor leaves the card checking, without its buttons,
// while the site checks the factor. Any other answer settles the card at once.
function answerOf(request: ApprovalRequest, resolve: (answer: ApprovalAnswer) => void, updateTurn: UpdateTurn,
  visible: boolean) {
  return (answer: ApprovalAnswer) => {
    if (confirmsFactor(request, answer)) {
      updateTurn((turn) => withActivity(turn, request.call, (activity) => ({
        ...activity, approval: { ...activity.approval!, checking: true }, decide: undefined,
      }), visible));
    }
    resolve(answer);
  };
}

// What a settled card keeps of the card that waited: all but the line of a factor being checked.
function settledFrom(approval: ToolApproval | undefined): Partial<ToolApproval> {
  if (!approval) {
    return {};
  }
  const { checking, ...kept } = approval;
  return checking === undefined ? approval : kept;
}

// The approval of one question's run. The answer of a card resolves once, and a card the run no longer waits for, as
// after Stop, takes no answer.
export function runApproval({ setting, memory, guard, updateTurn, allowAnyway, callShown, keepBlock }:
  RunApprovalOptions): ConversationApproval {
  return {
    policy: approvalPolicyOf(setting),
    memory,
    ask: (request) => new Promise<ApprovalAnswer>((resolve) => {
      const visible = guard.toolVisible(request.call.name);
      updateTurn((turn) => withActivity(turn, request.call,
        pendingCard(request, answerOf(request, resolve, updateTurn, visible)), visible));
    }),
    onUpdate: (call, { status, reason, ticket }, tool: ToolDefinition) => {
      if (status !== 'approved') {
        callShown();
      }
      // The gate gives the reason of every block, which the model reads in the block.
      if (status === 'blocked' && reason !== undefined) {
        keepBlock(call, reason);
      }
      updateTurn((turn) => withActivity(turn, call, (activity) => ({
        ...activity,
        approval: {
          ...settledFrom(activity.approval), status, reason, title: titleOf(tool), ...(ticket && { ticket }),
        },
        decide: undefined,
        allowAnyway: status === 'blocked' ? () => allowAnyway(call) : undefined,
      }), guard.toolVisible(call.name)));
    },
  };
}

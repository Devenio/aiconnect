// The run of one question of a chat, from the moment it is sent to its outcome: the answer as it streams and the
// tools as they run, written into the last turn; the guard's safe answer; or the failure in the visitor's words. A
// blocked call the visitor allows anyway continues the last turn with the same run's machinery, and so does Try again
// once an answer failed after its tools ran. The conversation is kept in `transcript` as the run goes (runRecord.ts):
// the model's answer that asks for tools as it arrives, each tool's result as it returns, and the answer once the run
// ends. What those tools did has happened, such as an order placed, so they stay whatever ends the run, a failure, a
// guard's stop, the visitor's stop or the page that goes, and the next model reads them while the turn shows them. A
// chat whose tool source can resume a call (`ToolSource.resume`) and that took back a last answer whose calls wait for
// their result continues that turn (`resumeWaitingCalls`): the conversation loop passes each call through the approval
// gate and asks the source for its result, running no tool.

import type { Dispatch, RefObject, SetStateAction } from 'react';
import {
  appendAnswer, failureCodeOf, GuardStop, runConversation, takesToolImages, toolResultsForModel,
} from '@tensorpass/aiconnect';
import type {
  AiConnect, ApprovalMemory, ApprovalSetting, ChatGuard, ChatMessage, ConnectionState, ContentPart,
  ConversationOptions, ProviderSession, ReadableParts, ToolCall, ToolSource, WalletFailureCode,
} from '@tensorpass/aiconnect';
import { partsForModel, UNKNOWN_READS } from '@tensorpass/aiconnect/attachments';
import { runApproval, withActivity } from './chatApproval.ts';
import { failureText } from './messages.ts';
import type { FailureMessages, ModuleMessages } from './messages.ts';
import { recordedGuard, recordedSession, RunRecord } from './runRecord.ts';
import { withinRequestBudget } from './transcriptBudget.ts';
import { lastTurnHooks } from './turnHooks.ts';
import type { TurnHooks } from './turnHooks.ts';
import type { AskedQuestion, ChatTurn, ToolActivity } from './useAiChat.ts';

// The reason a chat that leaves the page stops its answer with. The visitor's Stop aborts with the default reason,
// which cancels a task the site's MCP server runs; leaving stops the waiting and leaves the task to run, for the page
// that shows the chat next to resume the call.
export const PAGE_LEFT = new Error('The chat left the page');

function updateLast(turns: ChatTurn[], change: (turn: ChatTurn) => ChatTurn): ChatTurn[] {
  return [...turns.slice(0, -1), change(turns.at(-1)!)];
}

// The answer a chat runs, which `stop`, `reset` and the next run stop: its controller, and the end of its run once it
// wrote what it keeps. `asKept` gives its turn as the conversation keeps it should the page go while it runs, once the
// run started.
export interface RunningAnswer {
  controller: AbortController;
  ended: Promise<void>;
  asKept?: (turn: ChatTurn) => ChatTurn;
}

interface TurnWrites {
  updateTurn: (change: (turn: ChatTurn) => ChatTurn) => void;
  // Replaces the last `replaced` messages of the transcript with `messages`, and keeps the conversation for the next
  // page at once with `keep`.
  record: (replaced: number, messages: ChatMessage[], keep: boolean) => void;
}

// The writes of one question's run. A run that was stopped, by `stop`, by `reset` or by a question sent while it
// ran, writes nothing more of its answer as it goes on: a session may end a stopped answer with the text it had in
// place of an error. The run's messages in the transcript, and what the run's turn loses once it stopped, go through
// `lasting`, which a conversation that started again since, by `reset`, ignores. The next run waits for the stopped
// one to end, so the last turn is still the stopped run's. The run flags its turn as stopped the moment it stops,
// when that turn is still the last: a question sent while it ran stops it before adding its own turn.
interface RunWrites {
  updateTurn: TurnWrites['updateTurn'];
  lasting: TurnWrites;
}

interface WriteTargets {
  setTurns: Dispatch<SetStateAction<ChatTurn[]>>;
  transcript: RefObject<ChatMessage[]>;
  // Keeps the conversation for the next page (useKeptConversation.ts).
  keep: () => void;
  // Counts the times the conversation started again.
  restarts: RefObject<number>;
}

function turnWrites({ setTurns, transcript, keep }: WriteTargets, live: () => boolean): TurnWrites {
  return {
    updateTurn: (change) => {
      if (live()) {
        setTurns((current) => updateLast(current, change));
      }
    },
    record: (replaced, messages, keepNow) => {
      if (live()) {
        transcript.current = [...transcript.current.slice(0, transcript.current.length - replaced), ...messages];
        if (keepNow) {
          keep();
        }
      }
    },
  };
}

// The writes of a run on `targets`. A run stopped while it waited for the run it stopped to end starts stopped.
function runWrites(signal: AbortSignal, targets: WriteTargets): RunWrites {
  const flagStopped = () => targets.setTurns((current) => updateLast(current, (turn) => ({
    // A card that waited has nothing left to answer, so it loses `decide`.
    ...turn, stopped: true, tools: turn.tools.map((activity) => ({ ...activity, decide: undefined })),
  })));
  if (signal.aborted) {
    flagStopped();
  } else {
    signal.addEventListener('abort', flagStopped, { once: true });
  }
  const conversation = targets.restarts.current;
  return {
    updateTurn: turnWrites(targets, () => !signal.aborted).updateTurn,
    lasting: turnWrites(targets, () => targets.restarts.current === conversation),
  };
}

// What a chat with approval keeps across its questions: the site's setting, the conversation's memory and the way
// a blocked call is allowed anyway.
export interface ChatApproval {
  setting: ApprovalSetting;
  memory: ApprovalMemory;
  allowAnyway: (call: ToolCall) => void;
}

interface QuestionRun {
  session: ProviderSession;
  // The ids of the calls the chat shows, in every turn, which no call of the run's answers takes.
  shownCalls: () => string[];
  // Whether the tools' images reach the model of this question.
  toolImages: boolean;
  tools?: ToolSource;
  guard: ChatGuard;
  // What the run writes into the conversation as it goes, after the visitor's message when it asked one.
  record: RunRecord;
  signal: AbortSignal;
  writes: RunWrites;
  turn: TurnHooks;
  approval?: ChatApproval;
  // The id of the conversation, which each call and each resume passes to the tool source.
  conversationId?: string;
}

// The options every run of the chat gives the conversation loop, with the session and the guard through which the
// run's record follows it. The tools' images of earlier questions count in the request as the model will read them, so
// they give way before the visitor's attachments do.
function conversationOf(run: QuestionRun, messages: ChatMessage[]): ConversationOptions {
  const { session, shownCalls, tools, guard, toolImages, signal, writes, approval, turn, record, conversationId } = run;
  const { onText, callShown } = turn;
  const sent = withinRequestBudget(toolResultsForModel(messages, toolImages));
  return {
    session: recordedSession(session, record, shownCalls), guard: recordedGuard(guard, sent.length, record),
    tools, toolImages, signal, onText, messages: sent,
    onToolCall: (call) => {
      record.started(call);
      turn.onToolCall(call);
    },
    onToolResult: (call, result) => {
      turn.onToolResult(call, result);
      record.returned(call, result);
    },
    approval: approval && runApproval({
      ...approval, guard, updateTurn: writes.updateTurn, callShown,
      keepBlock: (call, reason) => record.blocked(call, reason),
    }),
    ...(conversationId && { conversationId }),
  };
}

// Shows the safe answer in place of what a guard stopped: the site's own, or the module's words for a
// stopped question or answer. A stopped answer stays in the transcript as the safe answer, after the calls and results
// the run saved before it, so the model reads the exchange without the text it should not have written; a stopped
// question never reaches it. The answer the guard stopped leaves the conversation, its calls never having run. The
// turn keeps the words of the answers saved before, and the safe answer takes the place of the words written since.
function showStop(stop: GuardStop, run: QuestionRun, copy: ModuleMessages) {
  const refusal = stop.reason === 'too-long' ? copy.guardTooLong : copy.guardQuestion;
  const safeAnswer = run.guard.policy.safeAnswer ?? (stop.stage === 'question' ? refusal : copy.guardAnswer);
  run.record.interrupted();
  const takeBack = run.turn.takeBackText();
  run.writes.updateTurn((turn) => {
    const kept = takeBack(turn);
    return { ...kept, answer: appendAnswer(kept.answer, safeAnswer, true), blocked: stop.stage };
  });
  if (stop.stage === 'answer') {
    run.record.appended({ role: 'assistant', content: safeAnswer });
  }
}

// What an answer the visitor stopped, or a question sent while it ran, leaves: the calls and results the run saved
// are in the conversation with the question, so the next question's model reads what the tools did, such as an order
// placed, and the turn loses the words written since, which no model reads. A run that saved nothing keeps nothing,
// and its turn keeps the words written until then.
function showStopped(run: QuestionRun) {
  run.record.interrupted(run.signal.reason === PAGE_LEFT && run.tools?.resume !== undefined);
  if (run.record.kept) {
    run.writes.lasting.updateTurn(run.turn.takeBackText());
  }
}

// An answer that failed: its words, and its code (failures.ts of the core), by which the module offers what
// fits, such as the plans for a TensorPass account signed in on the page that has none. `cause` is what the answer
// failed with, as the wallet, the provider or the conversation loop threw it, the way `Error.cause` holds an error:
// the developer reads its message and stack, and the visitor reads `text` alone.
export interface AnswerFailure {
  text: string;
  code: WalletFailureCode | null;
  cause: unknown;
}

// What a question's run needs from the hook besides the question.
export interface SendContext {
  connection: Extract<ConnectionState, { status: 'connected' }>;
  // The site allows the tools' images.
  toolImages: boolean;
  guard: ChatGuard;
  tools?: ToolSource;
  approval?: ChatApproval;
  transcript: RefObject<ChatMessage[]>;
  // The turns as written last.
  turns: RefObject<ChatTurn[]>;
  // Where the messages of each turn begin in the transcript, turn by turn, so the conversation kept for the next page
  // gives each turn its own (savedConversation.ts).
  turnStarts: RefObject<number[]>;
  keep: () => void;
  restarts: RefObject<number>;
  running: RefObject<RunningAnswer | null>;
  setTurns: Dispatch<SetStateAction<ChatTurn[]>>;
  setFailure: Dispatch<SetStateAction<AnswerFailure | null>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  copy: ModuleMessages;
  failures: { client: AiConnect; messages: FailureMessages };
  // The id of the conversation the chat keeps (useKeptConversation.ts), absent for a chat that keeps none.
  conversationId?: string;
}

// The words of a failed answer, from its code. An account signed in on the page answers with no wallet.
function answerFailure(reason: unknown, { connection, failures }: SendContext): AnswerFailure {
  const host = connection.account ? null : failures.client.walletHost;
  return {
    text: failureText(reason, { account: connection.providerName, host, messages: failures.messages }),
    code: failureCodeOf(reason),
    cause: reason,
  };
}

// The visitor's message: the text, then the attachments as the account that answers reads them.
async function askedMessage(
  question: AskedQuestion, reads: ReadableParts, updateTurn: RunWrites['updateTurn'],
): Promise<ChatMessage> {
  if (question.attachments.length === 0) {
    return { role: 'user', content: question.text };
  }
  const { parts, unread } = await partsForModel(question.attachments, reads);
  if (unread) {
    updateTurn((turn) => ({ ...turn, unread }));
  }
  const text: ContentPart[] = question.text ? [{ type: 'text', text: question.text }] : [];
  return { role: 'user', content: [...text, ...parts] };
}

// What the model of the question reads, once the client knows it: an account signed in on the page looks it up in
// its provider's catalog, and the question waits for that lookup, so its files and its tools' images go as the model
// reads them. A stop ends the wait at once. The run takes the session and the tools' images of that state. A state
// that left `connected` meanwhile, as after a sign out, keeps the connection the question was sent on, whose session
// then answers why it cannot.
async function settledReads(run: QuestionRun, context: SendContext): Promise<ReadableParts> {
  const settled = await context.failures.client.settledState(run.signal);
  const connection = settled.status === 'connected' ? settled : context.connection;
  run.session = connection.session;
  run.toolImages = context.toolImages && takesToolImages(connection);
  return connection.reads ?? UNKNOWN_READS;
}

// Shows an answer that failed. The calls and results the run saved before the failure are in the conversation, so the
// model reads what the tools did, such as an order placed, and Try again continues the turn from their results in
// place of running them again; the turn keeps their calls and loses the words written since. A question that added
// nothing to the conversation leaves its turn failed, and Try again asks it again. A run that continues a turn, after
// Allow anyway or Try again, continues an exchange the conversation already holds.
function showFailure(cause: unknown, run: QuestionRun, context: SendContext) {
  run.record.interrupted();
  if (run.record.asked && !run.record.kept) {
    run.writes.updateTurn((turn) => ({ ...turn, failed: true }));
  } else {
    run.writes.updateTurn(run.turn.takeBackText());
  }
  context.setFailure(answerFailure(cause, context));
}

// Keeps the messages the run added, the answer that ended it last, in place of what it saved as it went. A session
// may end an answer the visitor stopped with the text it had, in place of an error: that text, which no model reads,
// is left out as for any stop.
function keepAnswer(run: QuestionRun, added: ChatMessage[]) {
  if (run.signal.aborted) {
    showStopped(run);
  } else {
    run.record.ended(added);
  }
}

// Writes how a run ended before its answer did: stopped by the visitor or by the next run, stopped by a guard, or
// failed. What it saved as it went is in the conversation already.
function showEnd(reason: unknown, run: QuestionRun, context: SendContext) {
  if (run.signal.aborted) {
    showStopped(run);
  } else if (reason instanceof GuardStop) {
    showStop(reason, run, context.copy);
  } else {
    showFailure(reason, run, context);
  }
}

// The turn a run writes into: a question's own, which it adds, or the last turn, which a run that continues it
// changes as it starts.
type TurnOpening = { asked: ChatTurn } | { continued: (turn: ChatTurn) => ChatTurn };

// A call stays allowed anyway from the last turn alone, so the turns before a new question lose the offer.
const withoutAllowAnyway = (turn: ChatTurn): ChatTurn => (turn.tools.some((activity) => activity.allowAnyway)
  ? { ...turn, tools: turn.tools.map((activity): ToolActivity => ({ ...activity, allowAnyway: undefined })) }
  : turn);

// Opens the run's turn. A question's turn holds the messages from the end of the transcript on, since the run
// before it has ended and written all it keeps, whatever its calls became: run, refused by a rule, declined,
// interrupted or never started.
function openTurn({ setTurns, transcript, turnStarts }: SendContext, opening: TurnOpening): void {
  if ('continued' in opening) {
    setTurns((current) => updateLast(current, opening.continued));
    return;
  }
  turnStarts.current = [...turnStarts.current, transcript.current.length];
  setTurns((current) => [...current.map(withoutAllowAnyway), opening.asked]);
}

// Runs `work` as the chat's one running answer and writes its outcome: the answer, the guard's safe answer, or the
// failure. Starting a run stops the one that runs, as `stop` does: it would otherwise go on writing into the new
// run's turn, and join the transcript after it once it ends. The new run starts once the stopped one settled what it
// saved, so its model reads what the tools did, and a chat that started again meanwhile starts nothing. `opening`
// gives the turn the run writes into.
function runOnChat(context: SendContext, opening: TurnOpening,
  work: (run: QuestionRun) => Promise<void>): Promise<void> {
  const { running, restarts, setBusy } = context;
  const previous = running.current;
  previous?.controller.abort();
  const controller = new AbortController();
  const answer: RunningAnswer = { controller, ended: Promise.resolve() };
  running.current = answer;
  setBusy(true);
  const conversation = restarts.current;
  const begin = () => (restarts.current === conversation ? runAnswer(context, answer, opening, work) : undefined);
  answer.ended = (previous ? previous.ended.then(begin) : Promise.resolve(begin())).finally(() => {
    // A run started after a stop has taken over; its own end clears `busy`. A run that ended is no longer the one
    // `stop` or the next question stops.
    if (running.current === answer) {
      running.current = null;
      setBusy(false);
    }
  });
  return answer.ended;
}

// The running turn as the conversation keeps it should the page go: once the run saved a message, without the words
// written since, and with the calls of the answer saved last, which the turn may not show yet, so the next page shows
// the calls its model reads.
function keptTurn(turn: ChatTurn, run: QuestionRun): ChatTurn {
  const shown = run.record.kept ? run.turn.withoutUnsettled(turn) : turn;
  return run.record.askedCalls().reduce((kept, call) => withActivity(kept, call, (activity) => activity,
    run.guard.toolVisible(call.name)), shown);
}

// Runs `work` on the turn `opening` gives. Should the page go while it runs, the conversation keeps that turn as a
// stop leaves it (`keptTurn`).
async function runAnswer(context: SendContext, answer: RunningAnswer, opening: TurnOpening,
  work: (run: QuestionRun) => Promise<void>): Promise<void> {
  const { connection, guard, tools, approval, setFailure, conversationId } = context;
  const { signal } = answer.controller;
  setFailure(null);
  openTurn(context, opening);
  const writes = runWrites(signal, context);
  const turn = lastTurnHooks(writes.updateTurn, guard);
  const record = new RunRecord({ write: writes.lasting.record, settle: turn.settle, unsettle: turn.unsettle });
  const shownCalls = () => context.turns.current.flatMap((shown) => shown.tools.map((activity) => activity.call.id));
  const run: QuestionRun = { session: connection.session, shownCalls, toolImages: false, tools, guard, signal, writes,
    turn, record, approval, ...(conversationId && { conversationId }) };
  answer.asKept = (shown) => keptTurn(shown, run);
  try {
    await work(run);
  } catch (reason) {
    showEnd(reason, run, context);
  }
}

// Sends one question and keeps the exchange in the transcript. A question that was stopped or failed adds nothing.
export function sendQuestion(question: AskedQuestion, context: SendContext): Promise<void> {
  const turn: ChatTurn = { question: question.text, attachments: question.attachments, answer: '', tools: [] };
  return runOnChat(context, { asked: turn }, async (run) => {
    run.record.asked = { role: 'user', content: question.text };
    const reads = await settledReads(run, context);
    const asked = await askedMessage(question, reads, run.writes.updateTurn);
    run.record.asked = asked;
    // A question stopped while its files were read asks the model nothing.
    run.signal.throwIfAborted();
    keepAnswer(run, await runConversation(conversationOf(run, [...context.transcript.current, asked])));
  });
}

// Continues the last turn from the conversation the model reads, with the tools offered, and with `allowedCall` run
// first when there is one.
function continueLast(context: SendContext, change: (turn: ChatTurn) => ChatTurn, allowedCall?: ToolCall) {
  return runOnChat(context, { continued: change }, async (run) => {
    await settledReads(run, context);
    keepAnswer(run, await runConversation({ ...conversationOf(run, context.transcript.current), allowedCall }));
  });
}

// Runs a call the Auto classifier blocked, once, because the visitor allowed it anyway, and continues the last turn
// with the model's answer to its result.
export function allowCall(call: ToolCall, context: SendContext): Promise<void> {
  const allowed = (turn: ChatTurn) => withActivity({ ...turn, stopped: false, failed: false }, call, (activity) => ({
    ...activity, approval: { ...activity.approval, status: 'approved' }, allowAnyway: undefined,
    answerBefore: turn.answer.length,
  }), context.guard.toolVisible(call.name));
  return continueLast(context, allowed, call);
}

// Answers the last turn again, whose answer failed once its tools ran: the conversation holds their calls and results,
// so the model answers those results, with the tools still offered, and runs none of them again.
export function continueTurn(context: SendContext): Promise<void> {
  return continueLast(context, (turn) => turn);
}

// Continues the last turn, whose answer's calls an earlier run left without a result (`waiting`): the conversation
// loop passes each one through the approval gate and asks the tool source for its result, running no tool, then asks
// the model. The turn, kept as stopped when the page left, runs again until its answer ends.
export function resumeWaitingCalls(context: SendContext, waiting: ToolCall[]): Promise<void> {
  return runOnChat(context, { continued: (turn) => ({ ...turn, stopped: false }) }, async (run) => {
    run.record.resuming(waiting);
    await settledReads(run, context);
    keepAnswer(run, await runConversation(conversationOf(run, context.transcript.current)));
  });
}

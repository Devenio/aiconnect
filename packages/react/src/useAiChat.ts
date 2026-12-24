// A conversation with the visitor's own model, using the site's tools. The site renders `turns`: what the visitor
// asked, the answer as it streams, and every tool call with its raw result, so tool results can be shown as the site's
// own cards. `stop` ends the answer in the wallet too. Every conversation runs under its guards, tuned with `guards`:
// a question or an answer they stop shows the site's safe answer in its place, and `linkAllowed` tells the interface
// which links of an answer it may draw. A question may carry the files the visitor attached, which reach the model as
// the account that answers reads them, and the images the site's tools return reach a model that reads them unless
// the site sets `toolImages: false`. With `approval`, a call shows its card in the turn's tool activity, which the
// site answers with `decide` (chatApproval.ts), and a call handed to a second person keeps its card until that person
// decides (cosignWatch.ts). The model's answer that asks for tools joins the conversation as it arrives, before any
// of them runs, and each tool's result as it returns (runRecord.ts), so an answer that then fails, is stopped by a
// guard or by `stop`, or runs as the visitor leaves the page keeps them: the next question reads what the tools did,
// the modules' Try again continues the turn from there, and an action they took, such as an order, is not asked for
// again. A call whose result never came, as when the page closed while it ran, reads to the model as interrupted
// with an unknown outcome (interruptedCalls.ts), unless the tool source can resume it, as `McpToolSource` does for a
// task its server keeps: the next page asks the source for its result and continues the turn. A chat that leaves the
// page, as on a route change, leaves such a task to run. The conversation is kept for the rest of the tab's visit,
// after each answer and each of those writes, so the next page of the site takes it back (savedConversation.ts). The
// kinds of call the visitor approved and the classifier's blocks are kept until `reset` or the next page. A chat a web
// account's sign in answered starts again once that sign in ends on this page or in another tab, and once another sign
// in replaces it (`useSignInEnd`). It drops its turns and stops its running answer. A second sign in that the visitor
// opens and cancels leaves the chat as it was. The session of the sign in that ended sends no request after it
// (webAccountSource.ts of the core), so the next account receives no request of the conversation.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject, SetStateAction } from 'react';
import { answeringState, createApprovalMemory, createChatGuard } from '@tensorpass/aiconnect';
import type {
  ApprovalAnswer, ApprovalMemory, ApprovalSetting, ChatGuard, ChatMessage, ConnectionState, GuardPolicy, ToolCall,
  ToolSource,
} from '@tensorpass/aiconnect';
import { UNKNOWN_READS } from '@tensorpass/aiconnect/attachments';
import type { PreparedAttachment } from '@tensorpass/aiconnect/attachments';
import { useAiConnect } from './AiConnectProvider.tsx';
import type { ToolApproval } from './chatApproval.ts';
import { allowCall, continueTurn, PAGE_LEFT, resumeWaitingCalls, sendQuestion } from './chatRun.ts';
import { useCosignWatch } from './cosignWatch.ts';
import { waitingCalls } from './interruptedCalls.ts';
import { signInEnded } from './savedConversation.ts';
import type { AnswerFailure, ChatApproval, RunningAnswer, SendContext } from './chatRun.ts';
import { useConversationKey, useKeptConversation } from './useKeptConversation.ts';

export type { AnswerFailure } from './chatRun.ts';

export interface ToolActivity {
  call: ToolCall;
  result: string | null;
  // False for a tool the site keeps out of the `visibleTools` of its guards, whose activity the
  // interface does not show.
  visible?: boolean;
  // The length of the turn's `answer` when the model asked for the call, or when the visitor allowed a blocked call
  // anyway: the text from there on is what the model wrote after it, so an interface can leave out an announcement the
  // visitor's decision made out of date.
  answerBefore?: number;
  // How the call was approved, for a chat with `approval`: a card that waits, a call approved, declined, left to
  // expire or blocked by the Auto classifier with its reason. A call that ran with no card has none.
  approval?: ToolApproval;
  // Answers the card while it waits.
  decide?: (answer: ApprovalAnswer) => void;
  // Runs a blocked call once, the visitor having allowed it anyway. It is offered on the last turn alone.
  allowAnyway?: () => void;
  // Withdraws the request of a call that waits for a second person, while the chat follows it (cosignWatch.ts).
  withdraw?: () => void;
}

// A question as the visitor sends it: the text they typed or dictated and the files they attached.
export interface AskedQuestion {
  text: string;
  attachments: PreparedAttachment[];
}

export interface ChatTurn {
  question: string;
  // The files the visitor attached to the question.
  attachments?: PreparedAttachment[];
  // The attached images and pages the answering model does not read, such as images for a text only model.
  unread?: number;
  answer: string;
  tools: ToolActivity[];
  // The guard stopped the question before it left the page, or the answer as it came; `answer` then
  // holds the site's safe answer, after the words of the steps whose tools ran before the stop.
  blocked?: 'question' | 'answer';
  // The answer was stopped before its end, by `stop`, by a question sent while it ran or by the visitor leaving the
  // page; `answer` keeps the words written until then. Once the model asked for tools, the conversation keeps their
  // calls and results, and `answer` loses the words written since, which the model never reads.
  stopped?: boolean;
  // The answer failed before the model asked for any tool; the hook's `error` says why while it is the last turn. A
  // failed turn adds nothing to the conversation the model reads. An answer that failed after the model asked for
  // tools is no failed turn: the conversation keeps their calls and results, and the turn shows them.
  failed?: boolean;
}

export interface UseAiChatOptions {
  system: string;
  tools?: ToolSource;
  // The site's own values for the guards every conversation runs under, read at the conversation's first
  // question.
  guards?: GuardPolicy;
  // Whether the images the site's tools return reach a model that reads them; on unless `false`. The guards read
  // text only, so a site whose tools return images it does not control turns them off.
  toolImages?: boolean;
  // Tool approval, off unless the site sets it: `ask`, `auto`, `trust`, or a policy with the site's rules
  // (@tensorpass/aiconnect/approval). A site that sets nothing runs every tool as soon as the model asks.
  approval?: ApprovalSetting;
}

// Before the first question there is no answer, so no link to draw.
const NO_LINKS = () => false;

// Whether the chat left the page, as on a route change or when its element is removed. Leaving stops the answer it
// runs, and a question sent after it, as one queued while the visitor connected, asks nothing: either would go on
// streaming on the visitor's account, and run the site's tools, for a turn no one sees. Leaving stops the answer with
// its own reason (`PAGE_LEFT`), which leaves a task the site's server runs going for the page that shows the chat
// next. The cleanup reads the answer running at that moment, as `stop` does. StrictMode's second run of the effect
// finds the chat on the page again.
function useLeftPage(leave: () => void): RefObject<boolean> {
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      leave();
    };
  }, [leave]);
  return left;
}

// The state of a chat: its transcript, the times it started again, the answer it runs, the conversation's guard and
// approvals, and its turns. The guard is created at the conversation's first question and kept until `reset`, in a
// ref for the questions and in the state for the links the interface draws. The turns are also held in a ref, written
// at each change, which the conversation kept for the next page reads at once, before the chat renders them again,
// with where each turn's messages begin in the transcript, so it keeps each turn with its own.
function useChatState(system: string) {
  const transcriptRef = useRef<ChatMessage[]>([{ role: 'system', content: system }]);
  const runningRef = useRef<RunningAnswer | null>(null);
  const activeGuardRef = useRef<ChatGuard | null>(null);
  const [guard, setGuard] = useState<ChatGuard | null>(null);
  const [turns, setShownTurns] = useState<ChatTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<AnswerFailure | null>(null);
  const approvalMemoryRef = useRef<ApprovalMemory>(createApprovalMemory());
  const restartsRef = useRef(0);
  const latestTurnsRef = useRef<ChatTurn[]>(turns);
  const turnStartsRef = useRef<number[]>([]);
  const setTurns = useCallback((change: SetStateAction<ChatTurn[]>) => {
    latestTurnsRef.current = typeof change === 'function' ? change(latestTurnsRef.current) : change;
    setShownTurns(latestTurnsRef.current);
  }, [latestTurnsRef, setShownTurns]);
  return {
    transcriptRef, restartsRef, runningRef, activeGuardRef, approvalMemoryRef, guard, setGuard, turns, setTurns, busy,
    setBusy, failure, setFailure, latestTurnsRef, turnStartsRef,
  };
}

type ChatState = ReturnType<typeof useChatState>;

// The context of a run on the connection, read when the run starts, with the conversation's guard and `keep`, which
// keeps the conversation for the next page. A blocked call the visitor allows anyway runs on the connection of that
// moment, unless an answer runs or the chat left the page.
function useRunContext(options: UseAiChatOptions, chat: ChatState, left: RefObject<boolean>,
  { keep, conversationId }: { keep: () => void; conversationId: () => string | undefined }) {
  const { client, moduleMessages, failureMessages } = useAiConnect();
  const { tools, guards, toolImages = true, approval } = options;
  const { transcriptRef, turnStartsRef, restartsRef, runningRef, activeGuardRef, approvalMemoryRef } = chat;
  const { setGuard, setTurns, setFailure, setBusy, latestTurnsRef } = chat;
  return useCallback(function contextOf(connection: SendContext['connection']): SendContext {
    activeGuardRef.current ??= createChatGuard(guards);
    setGuard(activeGuardRef.current);
    // A call blocked in this conversation runs only in it: once the chat started again, as New chat or the end of the
    // sign in that answered does, an interface that still holds the card's `allowAnyway` runs nothing.
    const restarts = restartsRef.current;
    const allowAnyway = (call: ToolCall) => {
      const now = answeringState(client.state);
      if (!runningRef.current && !left.current && now && restartsRef.current === restarts) {
        void allowCall(call, contextOf(now));
      }
    };
    const chatApproval: ChatApproval | undefined = approval
      ? { setting: approval, memory: approvalMemoryRef.current, allowAnyway }
      : undefined;
    const conversation = conversationId();
    return { connection, toolImages, guard: activeGuardRef.current, tools, approval: chatApproval,
      transcript: transcriptRef, turns: latestTurnsRef, turnStarts: turnStartsRef, keep, restarts: restartsRef,
      running: runningRef, setTurns, setFailure, setBusy, copy: moduleMessages,
      failures: { client, messages: failureMessages }, ...(conversation && { conversationId: conversation }) };
  }, [client, tools, guards, toolImages, approval, moduleMessages, failureMessages, left, keep, conversationId,
    transcriptRef, latestTurnsRef, turnStartsRef, restartsRef, runningRef, activeGuardRef, approvalMemoryRef, setGuard,
    setTurns, setFailure, setBusy]);
}

// The runs a chat starts on the connection of that moment, unless the chat left the page: a question, and the last
// turn continued. The session is read from the client when the question is sent, so a question kept while the wallet
// connected the site goes out as soon as the client is connected. Without a wallet or an account, a site with a site
// key answers with TensorPass's free answers while the visitor has some left (answeringState).
function useRuns(contextOf: (connection: SendContext['connection']) => SendContext, left: RefObject<boolean>) {
  const { client } = useAiConnect();
  const send = useCallback(async (question: string | AskedQuestion) => {
    const connection = answeringState(client.state);
    const asked = typeof question === 'string' ? { text: question, attachments: [] } : question;
    const text = asked.text.trim();
    if (left.current || !connection || (!text && asked.attachments.length === 0)) {
      return;
    }
    await sendQuestion({ ...asked, text }, contextOf(connection));
  }, [client, contextOf, left]);
  const continueLast = useCallback(async () => {
    const connection = answeringState(client.state);
    if (!left.current && connection) {
      await continueTurn(contextOf(connection));
    }
  }, [client, contextOf, left]);
  return { send, continueLast };
}

// Once the page took back a conversation whose last answer's calls wait for their result, continues that turn once
// (chatRun.ts): the run it starts asks the tool source for each result.
function useResumedCalls(restored: boolean, chat: ChatState,
  contextOf: (connection: SendContext['connection']) => SendContext, left: RefObject<boolean>) {
  const { client } = useAiConnect();
  const resumedRef = useRef(false);
  const { transcriptRef } = chat;
  useEffect(() => {
    const connection = answeringState(client.state);
    const waiting = waitingCalls(transcriptRef.current);
    if (!restored || resumedRef.current || left.current || !connection || waiting.length === 0) {
      return;
    }
    resumedRef.current = true;
    void resumeWaitingCalls(contextOf(connection), waiting);
  }, [restored, client, contextOf, left, transcriptRef]);
}

// What takes turns back: `reset` starts the conversation again, and the answer it ran and the one that answer stopped
// keep nothing. `dropFailedTurn` takes back the last turn when it failed before the model asked for any tool and shows
// no text of its answer, so asking it again does not repeat it; such a turn holds no message of the transcript. A
// turn whose model asked for tools keeps their calls and results in the conversation.
function useTakeBacks(chat: ChatState, system: string, forget: () => void) {
  const { transcriptRef, turnStartsRef, restartsRef, runningRef, activeGuardRef, approvalMemoryRef } = chat;
  const { setGuard, setTurns, setFailure, latestTurnsRef } = chat;
  const reset = useCallback(() => {
    restartsRef.current += 1;
    runningRef.current?.controller.abort();
    transcriptRef.current = [{ role: 'system', content: system }];
    turnStartsRef.current = [];
    activeGuardRef.current = null;
    approvalMemoryRef.current = createApprovalMemory();
    setGuard(null);
    setTurns([]);
    setFailure(null);
    forget();
  }, [system, forget, restartsRef, runningRef, transcriptRef, turnStartsRef, activeGuardRef, approvalMemoryRef,
    setGuard, setTurns, setFailure]);
  const dropFailedTurn = useCallback(() => {
    const last = latestTurnsRef.current.at(-1);
    if (last?.failed && !last.answer) {
      setTurns((current) => current.slice(0, -1));
      turnStartsRef.current = turnStartsRef.current.slice(0, -1);
    }
    setFailure(null);
  }, [latestTurnsRef, turnStartsRef, setTurns, setFailure]);
  return { reset, dropFailedTurn };
}

// Runs `end` once the sign in of the web account that answered the chat ends, by the visitor, because its credential
// stopped opening the account, or because another sign in replaced it (`signInEnded`). React unmounts the effects of a
// chat it keeps hidden, as in an Activity, which Next.js uses for the pages a visitor left, so the chat reads the state
// again as it is shown, before the page paints, and compares it with the last one it saw. A second sign in tells
// nothing while it runs, so the chat compares the state after it with the one before it: a visitor who cancels it
// goes on with the sign in that answered. A sign out that leaves the wallet's check on the page starts it at once.
export function useSignInEnd(end: () => void): void {
  const { client } = useAiConnect();
  const previous = useRef<ConnectionState>(client.state);
  useLayoutEffect(() => {
    const follow = (next: ConnectionState) => {
      const before = previous.current;
      if (next.status !== 'signingIn') {
        previous.current = next;
      }
      if (signInEnded(before, next)) {
        end();
      }
    };
    follow(client.state);
    return client.subscribe(follow);
  }, [client, end]);
}

// The chat, with its conversation kept under `key` (useKeptConversation.ts), or under none when it is null. The
// modules give a key of their own form, and their Try again continues a turn whose tools ran before its answer failed
// with `continueTurn`, which `useAiChat` leaves out.
export function useChatKeptUnder(options: UseAiChatOptions, key: string | null) {
  const { system, guards } = options;
  const { client, state } = useAiConnect();
  const chat = useChatState(system);
  const { transcriptRef, turnStartsRef, runningRef, activeGuardRef, setGuard, setTurns } = chat;
  const { turns, busy, latestTurnsRef } = chat;
  const stop = useCallback(() => runningRef.current?.controller.abort(), [runningRef]);
  const left = useLeftPage(useCallback(() => runningRef.current?.controller.abort(PAGE_LEFT), [runningRef]));
  const { restored, forget, keep, conversationId } = useKeptConversation({ key, client, system, guards,
    transcript: transcriptRef,
    turnStarts: turnStartsRef, resumes: options.tools?.resume !== undefined, activeGuard: activeGuardRef, setGuard,
    setTurns, running: { turns, busy, latestTurns: latestTurnsRef, answer: runningRef } });
  const contextOf = useRunContext(options, chat, left, { keep, conversationId });
  const { send, continueLast } = useRuns(contextOf, left);
  useResumedCalls(restored, chat, contextOf, left);
  useCosignWatch(turns, setTurns, options.approval);
  const { reset, dropFailedTurn } = useTakeBacks(chat, system, forget);
  // The turns, the running answer and the conversation the tab kept belong to the sign in that answered them.
  useSignInEnd(reset);

  const answering = answeringState(state);
  const aiChat = {
    turns, send, stop, reset, dropFailedTurn, busy, error: chat.failure?.text ?? null,
    refusal: chat.failure?.code ?? null,
    // The last answer's failure, whose `cause` the site logs and the visitor never sees.
    failure: chat.failure,
    connected: state.status === 'connected',
    // Whether a question sent now gets an answer: the wallet or an account is connected, or TensorPass's free answers
    // answer the visitor (answeringState).
    answering: answering !== null,
    // TensorPass's free answers while no wallet or account answers: the count left, or why they ended.
    free: state.status === 'noWallet' ? state.free ?? null : null,
    reads: answering?.reads ?? UNKNOWN_READS,
    dictation: (state.status === 'connected' ? state.dictation : undefined) ?? null,
    linkAllowed: chat.guard?.linkAllowed ?? NO_LINKS,
    // The page took back the conversation an earlier page kept.
    restored,
  };
  return { chat: aiChat, continueTurn: continueLast };
}

export function useAiChat(options: UseAiChatOptions) {
  return useChatKeptUnder(options, useConversationKey('hook', options.system)).chat;
}

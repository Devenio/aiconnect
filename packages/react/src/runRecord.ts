// What a question's run writes into the conversation while the model answers, ahead of the run's end, the way AI
// Wallet's agents save their thread (aiwallet src/background/agentTurnRecord.ts). A tool's action, such as an order,
// happens on the site's server whatever ends the run, and the page may close at any moment, so the conversation holds
// each piece as soon as it exists:
//
// 1. The model's answer that asks for tools joins it as it arrives, before any of them runs, after the visitor's
//    question when the run asked one (`recordedSession`). Each of its calls holds an id no other call of the
//    conversation and no call the chat shows holds, given before the record, the loop and the turn read it.
// 2. Each tool's result joins it as the tool returns it, in the words `onToolResult` gives: its text, or the stand in
//    of a result with images. A call the Auto classifier blocked joins it with its block as the classifier gives it,
//    since the turn offers to allow that call anyway, which continues the exchange from the block.
// 3. Each request to the model carries every message of the run so far, as the loop holds them: they take the place
//    of what the record saved, the results of the calls the loop refused and the tools' images included. The guard
//    puts the request in its envelopes, so the record reads it as the guard receives it (`recordedGuard`).
// 4. At the run's end, the messages the loop returns take their place. A run that fails or stops keeps what it saved:
//    a call that started and has no result gets the interrupted result (interruptedCalls.ts), a blocked call keeps its
//    block, any other call that never started leaves its answer, and an answer left with no call leaves the
//    conversation, its words with it.
//
// Each write replaces the run's own messages at the end of the transcript, and each write ahead of the end keeps the
// conversation for the next page at once (useKeptConversation.ts). sessionStorage writes are synchronous, so a page
// closed right after a write keeps it.

import type {
  AssistantMessage, ChatGuard, ChatMessage, ProviderSession, ToolCall,
} from '@tensorpass/aiconnect';
import { withUniqueCallIds } from '@tensorpass/aiconnect';
import { blocked } from '@tensorpass/aiconnect/approval';
import { interruptedResult, withInterruptedResults } from './interruptedCalls.ts';

// The id the conversation loop gives a blocked call the visitor allowed anyway, the block holding the call's own id
// (toolLoop.ts). The record saves the call under it until the next request carries the loop's own messages.
const ALLOWED_SUFFIX = '_allowed';

export interface RecordWrites {
  // Replaces the last `replaced` messages of the transcript with `messages`, and keeps the conversation for the next
  // page at once with `keep`.
  write: (replaced: number, messages: ChatMessage[], keep: boolean) => void;
  // The words the turn streamed since the last answer the record saved belong to the answer it saves now.
  settle: () => void;
  // The answer saved last left the conversation, so its words no longer belong to it.
  unsettle: () => void;
}

export class RunRecord {
  // The visitor's message, or null for a run that continues the last turn.
  asked: ChatMessage | null = null;
  // The run's messages after the visitor's, as the record saved them.
  private entries: ChatMessage[] = [];
  // The messages of the transcript the last write gave.
  private written = 0;
  // The calls that stay in their answer whatever ends the run: those that started and those the classifier blocked.
  private readonly settledIds = new Set<string>();
  // The id a call allowed anyway goes under, by the call's own.
  private readonly sentIds = new Map<string, string>();
  // The answer saved since the last request, whose calls may not have started.
  private lastReply: AssistantMessage | null = null;
  // The calls an earlier run left without a result, whose results the run asks the source for, by id: the
  // conversation holds them.
  private readonly resumed = new Map<string, ToolCall>();
  private readonly writes: RecordWrites;

  constructor(writes: RecordWrites) {
    this.writes = writes;
  }

  // Whether the run added messages to the conversation.
  get kept(): boolean {
    return this.entries.length > 0;
  }

  // The model's answer that asks for tools the loop runs, as it arrives.
  replied(message: AssistantMessage): void {
    this.lastReply = message;
    this.save([...this.entries, message]);
    this.writes.settle();
  }

  // The calls the run asks the source to resume, which an earlier run left without a result.
  resuming(calls: ToolCall[]): void {
    for (const call of calls) {
      this.resumed.set(call.id, call);
    }
  }

  // A call about to run. A call no saved answer holds is the one the visitor allowed anyway, which the loop runs
  // under an id of its own in an answer of its own, unless the run resumes it: the conversation holds it.
  started(call: ToolCall): void {
    this.settledIds.add(call.id);
    if (this.resumed.has(call.id)) {
      return;
    }
    const saved = this.entries.some((message) => message.role === 'assistant'
      && message.toolCalls?.some((each) => each.id === call.id));
    if (!saved) {
      const sent = { ...call, id: `${call.id}${ALLOWED_SUFFIX}` };
      this.sentIds.set(call.id, sent.id);
      this.save([...this.entries, { role: 'assistant', content: '', toolCalls: [sent] }]);
    }
  }

  // A call's result, as `onToolResult` gives it.
  returned(call: ToolCall, result: string): void {
    const toolCallId = this.sentIds.get(call.id) ?? call.id;
    this.save([...this.entries, { role: 'tool', toolCallId, name: call.name, content: result }]);
  }

  // A call the Auto classifier blocked, with the block the model reads in place of its run, in the words of the
  // approval gate (approval/approvalGate.ts of the core).
  blocked(call: ToolCall, reason: string): void {
    this.settledIds.add(call.id);
    this.save([...this.entries, { role: 'tool', toolCallId: call.id, name: call.name, content: blocked(reason) }]);
  }

  // The run's messages a request to the model carries, as the loop holds them. The first request carries none.
  requested(messages: ChatMessage[]): void {
    this.lastReply = null;
    if (messages.length > 0) {
      this.save(messages);
    }
  }

  // The messages the loop returned at the run's end.
  ended(added: ChatMessage[]): void {
    this.save(added, false);
  }

  // A message the run adds once it ended, as the guard's safe answer.
  appended(message: ChatMessage): void {
    this.save([...this.entries, message], false);
  }

  // The end of a run that failed or stopped: the calls of the last answer that neither started nor were blocked leave
  // it, and each call that started without a result gets the interrupted result, a resumed one included, unless the
  // run leaves them waiting (`leavesWaiting`): a chat that left the page leaves them to the page that shows it next,
  // which asks the source to resume them.
  interrupted(leavesWaiting = false): void {
    const reply = this.lastReply;
    this.lastReply = null;
    const settled = reply?.toolCalls?.filter((call) => this.settledIds.has(call.id)) ?? [];
    let entries = this.entries;
    if (reply && settled.length === 0) {
      entries = entries.filter((message) => message !== reply);
      this.writes.unsettle();
    } else if (reply && settled.length < reply.toolCalls!.length) {
      entries = entries.map((message) => (message === reply ? { ...reply, toolCalls: settled } : message));
    }
    if (leavesWaiting) {
      this.save(entries);
      return;
    }
    const answered = new Set(entries.flatMap((message) => (message.role === 'tool' ? [message.toolCallId] : [])));
    const waited = [...this.resumed.values()].filter((call) => !answered.has(call.id)).map(interruptedResult);
    this.save(withInterruptedResults([...entries, ...waited]));
  }

  // The calls of the last answer saved, which the turn may not show yet.
  askedCalls(): ToolCall[] {
    return this.lastReply?.toolCalls ?? [];
  }

  private save(entries: ChatMessage[], keep = true): void {
    this.entries = entries;
    const messages = this.asked && entries.length > 0 ? [this.asked, ...entries] : entries;
    this.writes.write(this.written, messages, keep);
    this.written = messages.length;
  }
}

// The session the loop asks, which gives the record each answer whose tool calls the loop runs: an answer cut by its
// token limit, one given when no tool was offered and one that came once the request was stopped, by the visitor or
// by the guard that cut it, run none. A call that comes with no id, or with one the request's messages or a call the
// chat shows (`shown`) holds, gets an id of its own first (callIds.ts of the core): the chat finds each call's card
// and row by its id, and a card a Stop left on a turn keeps its call's id although the conversation no longer holds
// that call. The loop reads the same messages and leaves the ids as they come.
export function recordedSession(session: ProviderSession, record: RunRecord, shown: () => string[]): ProviderSession {
  return {
    get providerId() {
      return session.providerId;
    },
    get model() {
      return session.model;
    },
    async chat(request) {
      const response = await session.chat(request);
      const message = withUniqueCallIds(response.message, request.messages, shown());
      if (message.toolCalls?.length && request.tools?.length && response.finishReason !== 'length'
        && !request.signal?.aborted) {
        record.replied(message);
      }
      return message === response.message ? response : { ...response, message };
    },
  };
}

// The guard the loop runs under, which gives the record the messages of each request before it puts them in its
// envelopes: those after the `sent` messages the run started from are the run's own.
export function recordedGuard(guard: ChatGuard, sent: number, record: RunRecord): ChatGuard {
  return {
    ...guard,
    forModel: (messages) => {
      record.requested(messages.slice(sent));
      return guard.forModel(messages);
    },
  };
}

// The ids of a conversation's tool calls. A tool result answers its call by the call's id, and the chat finds the
// card and the row of a call by that id too, so each call of a conversation needs one that no earlier call used. Some
// providers number the calls of each answer from `call_0`, and so did the OpenAI wire for a provider that gives no id
// (webAccounts/openAiWire.ts), so two answers of one question could ask for different actions under one id: on main
// at 9d8e164, 23 December 2026, the chat showed the first answer's call on the card whose Approve ran the second's.
//
// `withUniqueCallIds` gives each call of an answer that comes with no id, or with an id the conversation already
// holds, the first id `call_0`, `call_1` and so on that neither the conversation nor the answer holds, before the
// approval gate, the hooks or the transcript read the answer. The calls of one answer that repeat an id keep one id
// between them, so the loop still runs only the first of them (toolLoop.ts), and the result it writes for each call
// carries that call's id. A provider's own id stays as it gave it when no earlier call used it, since the provider
// reads it back in the next request.

import type { AssistantMessage, ChatMessage } from './types.ts';

// The ids of the calls `messages` hold, from the answers that ask for them and from the results that answer them.
export function callIdsOf(messages: readonly ChatMessage[]): Set<string> {
  const ids = new Set<string>();
  for (const message of messages) {
    if (message.role === 'assistant') {
      message.toolCalls?.forEach((call) => ids.add(call.id));
    } else if (message.role === 'tool') {
      ids.add(message.toolCallId);
    }
  }
  return ids;
}

// The answer with an id of its own for each call that has none or repeats one of `earlier`, the messages the request
// carried, or one of `shown`, the ids an interface shows beside them, as a chat shows the calls of an answer it no
// longer keeps. Returns the answer itself when every call already has an id of its own.
export function withUniqueCallIds(
  message: AssistantMessage, earlier: readonly ChatMessage[], shown: Iterable<string> = [],
): AssistantMessage {
  const calls = message.toolCalls;
  if (!calls?.length) {
    return message;
  }
  const held = callIdsOf(earlier);
  for (const id of shown) {
    held.add(id);
  }
  if (calls.every((call) => call.id && !held.has(call.id))) {
    return message;
  }
  const taken = new Set([...held, ...calls.map((call) => call.id)]);
  const given = new Map<string, string>();
  let next = 0;
  const fresh = () => {
    while (taken.has(`call_${next}`)) {
      next += 1;
    }
    taken.add(`call_${next}`);
    return `call_${next}`;
  };
  const toolCalls = calls.map((call) => {
    if (call.id && !held.has(call.id)) {
      return call;
    }
    const id = (call.id && given.get(call.id)) || fresh();
    if (call.id) {
      given.set(call.id, id);
    }
    return { ...call, id };
  });
  return { ...message, toolCalls };
}

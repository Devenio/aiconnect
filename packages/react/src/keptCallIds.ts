// The ids of the calls of a conversation the tab kept, as a page takes it back (savedConversation.ts). Version 0.1.26
// could name the calls of two answers of one question with one id, as `call_0` each, and Anthropic refuses a request
// whose tool_use ids repeat with a 400, so the next question of such a conversation failed on an Anthropic model,
// through TensorPass or OpenRouter. A call that repeats the id of an earlier answer's call now gets the id
// `withUniqueCallIds` gives a new answer's call, the first `call_0`, `call_1` and so on the conversation does not hold.
// The results that follow its answer and the card of its turn take the same id. A conversation whose calls all have
// ids of their own reads back as it was kept.

import { withUniqueCallIds } from '@tensorpass/aiconnect';
import type { ChatMessage, ToolCall } from '@tensorpass/aiconnect';
import type { ChatTurn, ToolActivity } from './useAiChat.ts';

// What a page takes back of a conversation: its turns, and the exchange of messages each turn added.
interface KeptCalls {
  turns: ChatTurn[];
  exchanges: ChatMessage[][];
}

// A call of an answer as it was kept, with the id the answer reads back with.
interface Renamed {
  call: ToolCall;
  id: string;
}

// The calls of `answer`, each with its new id. The calls of one answer that share an id keep one between them, as
// `withUniqueCallIds` gives them, and only the first of them is a call the turn shows.
function renamedCalls(answer: ChatMessage, unique: ChatMessage): Renamed[] {
  const calls = answer.role === 'assistant' ? answer.toolCalls ?? [] : [];
  const ids = unique.role === 'assistant' ? unique.toolCalls ?? [] : [];
  return calls.flatMap((call, index) => (calls.findIndex(({ id }) => id === call.id) === index
    ? [{ call, id: ids[index].id }]
    : []));
}

// The turn's cards with the new ids of `renamed`, the calls of its answers in their order. Each call takes the next
// card that shows its tool under its old id, and a call of a tool the turn does not show takes none.
function renamedCards(tools: ToolActivity[], renamed: Renamed[]): ToolActivity[] {
  const cards = [...tools];
  let next = 0;
  for (const { call, id } of renamed) {
    // A card kept by an older version may lack its call.
    const shows = (card: Partial<ToolActivity>, index: number) => index >= next && card.call?.id === call.id
      && card.call.name === call.name;
    const at = cards.findIndex(shows);
    if (at === -1) {
      continue;
    }
    next = at + 1;
    if (id !== call.id) {
      cards[at] = { ...cards[at], call: { ...cards[at].call, id } };
    }
  }
  return cards;
}

// The exchange with a new id for each call that repeats the id of a call of `earlier`, the messages of the turns before
// it, or of an earlier answer of its own, and for each result of that call. Returns the exchange and the calls of its
// answers with their ids.
function renamedExchange(exchange: ChatMessage[], earlier: ChatMessage[]): [ChatMessage[], Renamed[]] {
  const renamed: Renamed[] = [];
  const messages: ChatMessage[] = [];
  let ids = new Map<string, string>();
  for (const message of exchange) {
    if (message.role === 'assistant') {
      const unique = withUniqueCallIds(message, [...earlier, ...messages]);
      const calls = renamedCalls(message, unique);
      renamed.push(...calls);
      ids = new Map(calls.map(({ call, id }) => [call.id, id]));
      messages.push(unique);
    } else if (message.role === 'tool') {
      const id = ids.get(message.toolCallId) ?? message.toolCallId;
      messages.push(id === message.toolCallId ? message : { ...message, toolCallId: id });
    } else {
      ids = new Map();
      messages.push(message);
    }
  }
  return [messages, renamed];
}

// The kept conversation with an id of its own for each call, in its answers, its results and its turns' cards.
export function withKeptCallIdsUnique(kept: KeptCalls): KeptCalls {
  const earlier: ChatMessage[] = [];
  let changed = false;
  const turns = [...kept.turns];
  const exchanges = kept.exchanges.map((exchange, index) => {
    const [messages, renamed] = renamedExchange(exchange, earlier);
    earlier.push(...messages);
    if (renamed.every(({ call, id }) => call.id === id)) {
      return exchange;
    }
    changed = true;
    turns[index] = { ...turns[index], tools: renamedCards(turns[index].tools, renamed) };
    return messages;
  });
  return changed ? { turns, exchanges } : kept;
}

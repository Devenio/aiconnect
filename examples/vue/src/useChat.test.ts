// The chat's composable with a scripted model: an answer that streams around a tool call, one that comes in one piece,
// a stop, a failure, a question asked too early and a chat that leaves the page, and what the next question tells the
// model after each.

import assert from 'node:assert/strict';
import test from 'node:test';
import { effectScope } from 'vue';
import type { ChatRequest, ChatResponse, ProviderSession, ToolSource } from '@tensorpass/aiconnect';
import { useChat } from './useChat.ts';

type Reply = (request: ChatRequest) => ChatResponse | Promise<ChatResponse>;

const CATALOG = '[{"title":"Piranesi"}]';
const TOOLS: ToolSource = {
  listTools: async () => [{ name: 'search_books', description: 'Find books', inputSchema: { type: 'object' } }],
  callTool: async () => CATALOG,
};

const says = (content: string): ChatResponse => (
  { message: { role: 'assistant', content }, finishReason: 'stop', model: 'scripted' }
);

const streams = (...pieces: string[]): Reply => ({ onText }) => {
  pieces.forEach((piece) => onText?.(piece));
  return says(pieces.join(''));
};

const searches = (text: string): Reply => ({ onText }) => {
  onText?.(text);
  const toolCalls = [{ id: 'call_1', name: 'search_books', arguments: { mood: 'calm' } }];
  return { message: { role: 'assistant', content: text, toolCalls }, finishReason: 'toolCalls', model: 'scripted' };
};

// Streams a piece, then waits for the visitor's stop as a wallet does, whose request rejects with the signal's reason.
const streamsUntilStopped = (piece: string): Reply => ({ onText, signal }) => {
  onText?.(piece);
  return new Promise((_, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
};

// The chat in a component's scope, and a model that gives one reply per request and records what it was asked. `begun`
// waits for the first words of an answer.
function openChat(...replies: Reply[]) {
  const asked: ChatRequest['messages'][] = [];
  const session: ProviderSession = {
    providerId: 'scripted',
    model: 'scripted',
    chat: async (request) => {
      asked.push(request.messages);
      return replies.shift()!(request);
    },
  };
  const scope = effectScope();
  const chat = scope.run(() => useChat('You recommend books.', TOOLS))!;
  const begun = async () => {
    while (!chat.answer.value) {
      await new Promise(setImmediate);
    }
  };
  return { chat, scope, asked, begun, ask: (question: string) => chat.ask(session, question) };
}

const roles = (messages: ChatRequest['messages']) => messages.map((message) => message.role);

// A stop that no longer reaches the answer would leave the test waiting for good.
const TIMEOUT = { timeout: 5_000 };

test('an answer streams around a tool call, and the next question carries the whole exchange', async () => {
  const { chat, asked, ask } = openChat(searches('Let me look.'), streams('Try ', 'Piranesi.'), streams('272 pages.'));
  const answering = ask('A calm book');
  assert.equal(chat.busy.value, true);
  await answering;
  assert.equal(chat.answer.value, 'Let me look.\n\nTry Piranesi.');
  assert.deepEqual(chat.toolCalls.value.map((call) => call.arguments), [{ mood: 'calm' }]);
  assert.equal(chat.busy.value, false);
  await ask('How long is it?');
  assert.equal(chat.answer.value, '272 pages.');
  assert.deepEqual(chat.toolCalls.value, []);
  assert.deepEqual(roles(asked[2]), ['system', 'user', 'assistant', 'tool', 'assistant', 'user']);
});

test('an answer that comes in one piece shows once it ends', async () => {
  const { chat, ask } = openChat(() => says('Try Gilead.'));
  await ask('A calm book');
  assert.equal(chat.answer.value, 'Try Gilead.');
});

test('a stopped answer keeps its words, is no error and stays out of the next question', TIMEOUT, async () => {
  const { chat, asked, begun, ask } = openChat(streamsUntilStopped('Try '), streams('Gilead.'));
  const answering = ask('A calm book');
  await begun();
  chat.stop();
  await answering;
  assert.deepEqual([chat.answer.value, chat.error.value, chat.busy.value], ['Try ', '', false]);
  await ask('Another one');
  assert.deepEqual(roles(asked[1]), ['system', 'user']);
});

test('a stopped answer that ends with the text it had stays out of the next question too', async () => {
  const { chat, asked, ask } = openChat(({ onText }) => {
    onText?.('Try ');
    chat.stop();
    return says('Try ');
  }, streams('Gilead.'));
  await ask('A calm book');
  assert.deepEqual([chat.answer.value, chat.error.value], ['Try ', '']);
  await ask('Another one');
  assert.deepEqual(roles(asked[1]), ['system', 'user']);
});

test('a failed question shows the message of the failure and stays out of the next question', async () => {
  const { chat, asked, ask } = openChat(() => Promise.reject(new Error('The plan is used up')), streams('Gilead.'));
  await ask('A calm book');
  assert.deepEqual([chat.error.value, chat.busy.value], ['The plan is used up', false]);
  await ask('Again');
  assert.equal(chat.error.value, '');
  assert.deepEqual(roles(asked[1]), ['system', 'user']);
});

test('a question asked while an answer runs is not sent', TIMEOUT, async () => {
  const { chat, asked, begun, ask } = openChat(streamsUntilStopped('Try '), streams('Gilead.'));
  const answering = ask('A calm book');
  await begun();
  await ask('Another one');
  assert.equal(chat.answer.value, 'Try ');
  chat.stop();
  await answering;
  assert.equal(asked.length, 1);
});

test('a chat that leaves the page stops its answer', TIMEOUT, async () => {
  const { chat, scope, begun, ask } = openChat(streamsUntilStopped('Try '));
  const answering = ask('A calm book');
  await begun();
  scope.stop();
  await answering;
  assert.equal(chat.error.value, '');
});

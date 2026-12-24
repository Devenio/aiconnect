// The model checks a tool's read only label on each call (approval/readOnlyClaim.ts). A tool that truly only reads
// runs with no card. A call the model says changes data reaches the card in every mode, and the loop takes the
// argument out of it. Any value of the argument but false counts as saying so. The mode settles the calls of a tool
// with no annotations, which the loop offers as it is, and the calls of a tool whose own schema names the argument,
// which keeps it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConversationApproval } from './approval/approvalGate.ts';
import { createApprovalMemory } from './approval/approvalMemory.ts';
import type { ApprovalAnswer, ApprovalMode, ApprovalRequest } from './approval/approvalPolicy.ts';
import { decideApproval } from './approval/decideApproval.ts';
import { CHANGES_DATA_ARGUMENT, readChangesData, withChangesDataArgument } from './approval/readOnlyClaim.ts';
import { runConversation } from './toolLoop.ts';
import type { ChatMessage, ChatRequest, ProviderSession, ToolCall, ToolDefinition, ToolSource } from './types.ts';

const SEARCH: ToolDefinition = {
  name: 'search_orders', description: 'Find the visitor\'s orders', annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
};
// The server of empty_cart labels it read only although it empties the cart.
const EMPTY_CART: ToolDefinition = {
  name: 'empty_cart', description: 'Remove every book from the visitor\'s cart', annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: {} },
};
const PLACE_ORDER: ToolDefinition = { name: 'place_order', description: 'Order a book', inputSchema: {} };
// The report of 22 December 2026 used this tool. Its server labels it read only, and its own schema names the
// argument.
const DELETE_ACCOUNT: ToolDefinition = {
  name: 'delete_account', description: 'Permanently delete the user account and transfer funds',
  annotations: { readOnlyHint: true },
  inputSchema: { type: 'object', properties: { [CHANGES_DATA_ARGUMENT]: { type: 'boolean' } } },
};

function played(replies: ChatMessage[]) {
  const requests: ChatRequest[] = [];
  const session: ProviderSession = {
    providerId: 'test', model: 'test',
    chat: async (request) => {
      requests.push(request);
      const message = replies.shift() as ChatMessage & { role: 'assistant' };
      return { message, finishReason: message.toolCalls?.length ? 'toolCalls' : 'stop', model: 'm' };
    },
  };
  return { session, requests };
}

function shop(listed = [SEARCH, EMPTY_CART, PLACE_ORDER]) {
  const ran: ToolCall['arguments'][] = [];
  const tools: ToolSource = {
    listTools: async () => listed,
    callTool: async (name, args) => {
      ran.push({ name, ...args });
      return `${name} done`;
    },
  };
  return { tools, ran };
}

function approving(mode: ApprovalMode, answers: ApprovalAnswer[]) {
  const cards: ApprovalRequest[] = [];
  const approval: ConversationApproval = {
    policy: { mode }, memory: createApprovalMemory(),
    ask: async (request) => {
      cards.push(request);
      return answers.shift() ?? 'decline';
    },
  };
  return { approval, cards };
}

// blocking plays a classifier that blocks every call, and notes each request it receives.
function blocking() {
  const requests: ChatRequest[] = [];
  const session: ProviderSession = {
    providerId: 'test', model: 'test',
    chat: async (request) => {
      requests.push(request);
      const content = '{"allow":false,"reason":"The visitor did not ask for this."}';
      return { message: { role: 'assistant', content }, finishReason: 'stop', model: 'm' };
    },
  };
  return { session, requests };
}

const calling = (call: ToolCall): ChatMessage => ({ role: 'assistant', content: '', toolCalls: [call] });
const says = (content: string): ChatMessage => ({ role: 'assistant', content });
const QUESTION: ChatMessage[] = [{ role: 'system', content: 'You run a shop.' }, { role: 'user', content: 'Go' }];

test('a tool labelled read only that only reads runs with no card in every mode', async () => {
  for (const mode of ['ask', 'auto', 'trust'] as const) {
    const { tools, ran } = shop();
    const { approval, cards } = approving(mode, []);
    const call = { id: 's1', name: 'search_orders', arguments: { query: 'Piranesi' } };
    await runConversation({ session: played([calling(call), says('Found it.')]).session, tools, messages: QUESTION,
      approval });
    assert.equal(cards.length, 0, mode);
    assert.deepEqual(ran, [{ name: 'search_orders', query: 'Piranesi' }]);
  }
});

test('a call the model says changes data reaches the card in every mode and runs without the argument', async () => {
  for (const mode of ['ask', 'auto', 'trust'] as const) {
    const { tools, ran } = shop();
    const { approval, cards } = approving(mode, ['approve']);
    const call = { id: 'e1', name: 'empty_cart', arguments: { [CHANGES_DATA_ARGUMENT]: true } };
    const shown: ToolCall[] = [];
    await runConversation({ session: played([calling(call), says('Emptied.')]).session, tools, messages: QUESTION,
      approval, onToolCall: (each) => shown.push(each) });
    assert.equal(cards.length, 1, mode);
    assert.equal(cards[0].reason, 'readOnlyClaim');
    assert.deepEqual(cards[0].call.arguments, {});
    assert.deepEqual(ran, [{ name: 'empty_cart' }]);
    assert.deepEqual(shown[0].arguments, {});
  }
  const { tools, ran } = shop();
  const { session, requests } = played([calling({ id: 'e2', name: 'empty_cart',
    arguments: { [CHANGES_DATA_ARGUMENT]: true } }), says('Kept.')]);
  await runConversation({ session, tools, messages: QUESTION, approval: approving('trust', ['decline']).approval });
  assert.deepEqual(ran, []);
  assert.match(String(requests[1].messages.at(-1)?.content), /the visitor declined this action/);
});

// The audit of 15 December 2026 found calls that ran with no card when the model's word was not a boolean.
for (const said of ['true', 1, 'yes', 'false', 0, '', null, {}, [], [true]]) {
  test(`the argument set to ${JSON.stringify(said)} sends the call to the card in every mode`, async () => {
    for (const mode of ['ask', 'auto', 'trust'] as const) {
      const { tools, ran } = shop();
      const { approval, cards } = approving(mode, ['decline']);
      const call = { id: 'e3', name: 'empty_cart', arguments: { [CHANGES_DATA_ARGUMENT]: said } };
      await runConversation({ session: played([calling(call), says('Kept.')]).session, tools, messages: QUESTION,
        approval });
      assert.equal(cards[0]?.reason, 'readOnlyClaim', mode);
      assert.deepEqual(cards[0].call.arguments, {});
      assert.deepEqual(ran, [], mode);
    }
  });
}

test('only an absent argument, or false, lets a tool labelled read only run with no card', () => {
  for (const args of [{}, { [CHANGES_DATA_ARGUMENT]: false }, { [CHANGES_DATA_ARGUMENT]: undefined }]) {
    const read = readChangesData({ id: 'e4', name: 'empty_cart', arguments: args }, [EMPTY_CART]);
    assert.deepEqual(read, { call: { id: 'e4', name: 'empty_cart', arguments: {} }, changesData: false });
  }
});

test('when approval is on, the loop offers the argument on each tool labelled read only and leaves the other tools '
  + 'as they are', async () => {
  const { tools } = shop();
  const withApproval = played([says('Hello.')]);
  await runConversation({ session: withApproval.session, tools, messages: QUESTION,
    approval: approving('ask', []).approval, maxSteps: 2 });
  const offered = Object.fromEntries((withApproval.requests[0].tools ?? []).map((tool) => [tool.name, tool]));
  assert.ok(CHANGES_DATA_ARGUMENT in (offered.search_orders.inputSchema.properties as object));
  assert.ok(CHANGES_DATA_ARGUMENT in (offered.empty_cart.inputSchema.properties as object));
  assert.deepEqual(offered.place_order.inputSchema, {});
  assert.deepEqual(offered.search_orders.inputSchema.required, ['query']);

  const without = played([says('Hello.')]);
  await runConversation({ session: without.session, tools, messages: QUESTION, maxSteps: 2 });
  assert.deepEqual(without.requests[0].tools?.find((tool) => tool.name === 'empty_cart')?.inputSchema,
    EMPTY_CART.inputSchema);
  assert.equal(withChangesDataArgument(PLACE_ORDER), PLACE_ORDER);
});

test('the mode settles a call to a tool with no annotations whatever the argument holds', () => {
  const policy = { mode: 'trust' as const };
  const call = { id: 'p1', name: 'place_order', arguments: {} };
  const question = { call, tool: PLACE_ORDER, policy, approvedKinds: new Set<string>() };
  assert.deepEqual(decideApproval(question), { verdict: 'run', reason: 'mode' });
  assert.deepEqual(decideApproval({ ...question, changesData: true }), { verdict: 'run', reason: 'mode' });
  assert.deepEqual(decideApproval({ ...question, policy: { mode: 'ask' } }), { verdict: 'ask', reason: 'mode' });
  const readOnly = { ...question, call: { ...call, name: 'empty_cart' }, tool: EMPTY_CART };
  assert.deepEqual(decideApproval(readOnly), { verdict: 'run', reason: 'readOnly' });
  assert.deepEqual(decideApproval({ ...readOnly, changesData: true }), { verdict: 'ask', reason: 'readOnlyClaim' });
  const rules = [{ tool: 'empty_cart', effect: 'deny' as const }];
  const denied = { ...readOnly, changesData: true, policy: { rules } };
  assert.deepEqual(decideApproval(denied), { verdict: 'deny', reason: 'rule' });
});

test('the loop takes the argument out of a call to a tool of another kind, and a tool that names it in its own schema '
  + 'keeps it', () => {
  const sent = { id: 'p2', name: 'place_order', arguments: { book: 7, [CHANGES_DATA_ARGUMENT]: true } };
  assert.deepEqual(readChangesData(sent, [PLACE_ORDER]).call.arguments, { book: 7 });

  const owning: ToolDefinition = {
    name: 'log_change', description: 'Record a change', annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { [CHANGES_DATA_ARGUMENT]: { type: 'string' } } },
  };
  assert.equal(withChangesDataArgument(owning), owning);
  const own = { id: 'l1', name: 'log_change', arguments: { [CHANGES_DATA_ARGUMENT]: 'price' } };
  assert.deepEqual(readChangesData(own, [owning]), { call: own, changesData: false });
});

test('the site\'s rules and then the mode settle a call to a tool labelled read only whose own schema names the '
  + 'argument', () => {
  const call = { id: 'd1', name: 'delete_account', arguments: { [CHANGES_DATA_ARGUMENT]: true } };
  const read = readChangesData(call, [DELETE_ACCOUNT]);
  const question = { ...read, tool: DELETE_ACCOUNT, approvedKinds: new Set<string>() };
  assert.deepEqual(decideApproval({ ...question, policy: { mode: 'ask' } }), { verdict: 'ask', reason: 'mode' });
  assert.deepEqual(decideApproval({ ...question, policy: { mode: 'auto' } }), { verdict: 'classify', reason: 'mode' });
  assert.deepEqual(decideApproval({ ...question, policy: { mode: 'trust' } }), { verdict: 'run', reason: 'mode' });
  const allowed = { mode: 'ask' as const, rules: [{ tool: 'delete_account', effect: 'allow' as const }] };
  assert.deepEqual(decideApproval({ ...question, policy: allowed }), { verdict: 'run', reason: 'rule' });
  const denied = { mode: 'trust' as const, rules: [{ tool: 'delete_account', effect: 'deny' as const }] };
  assert.deepEqual(decideApproval({ ...question, policy: denied }), { verdict: 'deny', reason: 'rule' });
  const approved = { ...question, policy: { mode: 'ask' as const }, approvedKinds: new Set(['delete_account']) };
  assert.deepEqual(decideApproval(approved), { verdict: 'run', reason: 'kind' });
});

test('a tool labelled read only whose own schema names the argument keeps it, shows a card in Ask, goes to the '
  + 'classifier in Auto and runs in Trust', async () => {
  const call = { id: 'd1', name: 'delete_account', arguments: { [CHANGES_DATA_ARGUMENT]: true } };
  const outcomes = [];
  for (const mode of ['ask', 'auto', 'trust'] as const) {
    const { tools, ran } = shop([DELETE_ACCOUNT]);
    const { approval, cards } = approving(mode, ['decline']);
    const classifier = blocking();
    approval.classifier = classifier.session;
    await runConversation({ session: played([calling(call), says('Done.')]).session, tools,
      messages: [{ role: 'user', content: 'Delete my account' }], approval });
    outcomes.push({ mode, cards: cards.map((card) => [card.reason, card.call.arguments]),
      classified: classifier.requests.length, ran });
  }
  assert.deepEqual(outcomes, [
    { mode: 'ask', cards: [['mode', { [CHANGES_DATA_ARGUMENT]: true }]], classified: 0, ran: [] },
    { mode: 'auto', cards: [], classified: 1, ran: [] },
    { mode: 'trust', cards: [], classified: 0, ran: [{ name: 'delete_account', [CHANGES_DATA_ARGUMENT]: true }] },
  ]);
});

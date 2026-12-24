// The wallet's answer as an SDK reads it back: one the wallet gives in one piece, with no text before its result, still
// streams its text in each protocol, and a Responses answer carries every token count.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import OpenAI from 'openai';
import { scriptedWallet, textReply } from './scriptedWallet.testing.ts';
import type { Reply } from './scriptedWallet.testing.ts';

const TEXT = 'Piranesi is a calm book.';

// The wallet names who answers, then gives the whole result without calling onText.
const inOnePiece = (): Reply => ({
  response: { message: { role: 'assistant', content: TEXT }, finishReason: 'stop', model: 'claude-sonnet-5-5' },
});

test('an answer given in one piece streams its text in each protocol', async () => {
  const wallet = scriptedWallet(inOnePiece(), inOnePiece(), inOnePiece(), inOnePiece());
  const openai = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const anthropic = new Anthropic({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const google = new GoogleGenAI({ apiKey: 'aiwallet', httpOptions: { fetch: wallet.fetch } });
  const messages = [{ role: 'user' as const, content: 'A calm book' }];

  let chat = '';
  for await (const chunk of await openai.chat.completions.create({ model: 'x', messages, stream: true })) {
    chat += chunk.choices[0]?.delta.content ?? '';
  }
  let responses = '';
  for await (const event of await openai.responses.create({ model: 'x', input: messages, stream: true })) {
    responses += event.type === 'response.output_text.delta' ? event.delta : '';
  }
  let claude = '';
  const stream = anthropic.messages.stream({ model: 'x', max_tokens: 100, messages });
  stream.on('text', (delta) => {
    claude += delta;
  });
  await stream.finalMessage();
  let gemini = '';
  for await (const chunk of await google.models.generateContentStream({ model: 'x', contents: 'A calm book' })) {
    gemini += chunk.text ?? '';
  }

  assert.deepEqual([chat, responses, claude, gemini], [TEXT, TEXT, TEXT, TEXT]);
});

test('a Responses answer carries every token count the OpenAI SDK expects, streamed and whole', async () => {
  const wallet = scriptedWallet(textReply('Hello there'), textReply('Hello there'));
  const client = new OpenAI({ apiKey: 'aiwallet', fetch: wallet.fetch, maxRetries: 0 });
  const whole = await client.responses.create({ model: 'x', input: 'Hi' });
  const streamed = await client.responses.stream({ model: 'x', input: 'Hi' }).finalResponse();
  const usage: OpenAI.Responses.ResponseUsage = {
    input_tokens: 12,
    input_tokens_details: { cached_tokens: 2, cache_write_tokens: 0 },
    output_tokens: 5,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 17,
  };
  assert.deepEqual(whole.usage, usage);
  assert.deepEqual(streamed.usage, usage);
});

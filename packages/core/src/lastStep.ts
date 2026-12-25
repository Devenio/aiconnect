// The last step of a run offers no tools, so the model has to conclude, and nothing told the model that it was
// concluding early: a model that searched one category at a time gave what it had found by then as the whole
// answer (#1146). Once tools ran, the last request says that no call is left, and asks the model to tell the
// visitor what it did not check. The note depends on what the model still had to do, since a question that
// needed exactly the steps it had is answered in full. It follows the last tool result, where a model follows it
// more reliably than in the system message (#1146).

import type { ChatMessage } from './types.ts';

export const LAST_STEP_INSTRUCTIONS = [
  'You have no tool calls left for this question, so answer now with the results you already have.',
  'If you still had something to look up or to do, tell the visitor what you did not check or did not do,',
  'and do not present the answer as complete.',
  'If the results already answer the whole question, answer normally and do not mention this limit.',
].join(' ');

// The request's messages with the note at the end of the last tool result, which in a run is the last message. It is
// added to what the guard already wrapped, so it stands outside the result's envelope, whose text the model reads as
// data. The messages given are left as they are.
export function withLastStepInstructions(messages: ChatMessage[]): ChatMessage[] {
  const at = messages.findLastIndex((message) => message.role === 'tool');
  const result = messages[at];
  if (result?.role !== 'tool') {
    return messages;
  }
  const content = typeof result.content === 'string'
    ? `${result.content}\n\n${LAST_STEP_INSTRUCTIONS}`
    : [...result.content, { type: 'text' as const, text: LAST_STEP_INSTRUCTIONS }];
  return messages.with(at, { ...result, content });
}

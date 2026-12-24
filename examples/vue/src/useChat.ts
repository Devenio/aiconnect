// A conversation on the visitor's AI. It keeps the transcript the model reads, and shows the last answer as it streams
// with the tools the model called for it.

import { onScopeDispose, ref } from 'vue';
import { appendAnswer, finalAnswer, runConversation } from '@tensorpass/aiconnect';
import type { ChatMessage, ProviderSession, ToolCall, ToolSource } from '@tensorpass/aiconnect';

export function useChat(system: string, tools: ToolSource) {
  const answer = ref('');
  const toolCalls = ref<ToolCall[]>([]);
  const busy = ref(false);
  const error = ref('');
  let transcript: ChatMessage[] = [{ role: 'system', content: system }];
  let running: AbortController | undefined;

  async function ask(session: ProviderSession, question: string): Promise<void> {
    if (busy.value) {
      return;
    }
    running = new AbortController();
    const { signal } = running;
    const asked: ChatMessage = { role: 'user', content: question };
    // Set by a tool call, so the text the model writes after it opens a paragraph of its own.
    let newStep = false;
    answer.value = '';
    toolCalls.value = [];
    error.value = '';
    busy.value = true;
    try {
      const added = await runConversation({
        session,
        tools,
        signal,
        messages: [...transcript, asked],
        onText: (delta) => {
          answer.value = appendAnswer(answer.value, delta, newStep);
          newStep = false;
        },
        onToolCall: (call) => {
          toolCalls.value.push(call);
          newStep = true;
        },
      });
      // A session may end a stopped answer with the text it had, in place of an error.
      signal.throwIfAborted();
      transcript = [...transcript, asked, ...added];
      // An account that answers in one piece streams nothing.
      answer.value ||= finalAnswer(added)?.content ?? '';
    } catch (failure) {
      // A stopped question keeps its words on the page and is no error. Like a failed one, it stays out of the
      // transcript, so the next question starts from the last whole exchange.
      if (!signal.aborted) {
        error.value = failure instanceof Error ? failure.message : String(failure);
      }
    } finally {
      busy.value = false;
    }
  }

  function stop(): void {
    running?.abort();
  }

  // A chat that leaves the page stops its answer, which would otherwise go on using the visitor's account.
  onScopeDispose(stop);

  return { answer, toolCalls, busy, error, ask, stop };
}

// The hooks through which a run writes the conversation's progress into the last turn, as the answer streams and the
// tools run, and the words they take back once the run ends: those streamed since the last answer the conversation
// saved belong to an answer no model reads again.

import { appendAnswer } from '@tensorpass/aiconnect';
import type { ChatGuard, ConversationHooks } from '@tensorpass/aiconnect';
import { withActivity } from './chatApproval.ts';
import type { UpdateTurn } from './chatApproval.ts';
import type { ChatTurn } from './useAiChat.ts';

// The hooks that write a run into the last turn, with what the run's own end takes back.
export interface TurnHooks extends Required<Pick<ConversationHooks, 'onText' | 'onToolCall' | 'onToolResult'>> {
  // A call the visitor saw on a card or as a block, which did not run: the text after it opens a paragraph too.
  callShown: () => void;
  // The conversation saved the model's answer, which holds the words streamed since the last one it saved.
  settle: () => void;
  // The answer saved last left the conversation, and its words are streamed words the model never reads again.
  unsettle: () => void;
  // The turn without the words streamed since the last answer the conversation saved, which no model reads.
  withoutUnsettled: (turn: ChatTurn) => ChatTurn;
  // The same change, made once as the run ends: the words it takes back are gone from the turn.
  takeBackText: () => (turn: ChatTurn) => ChatTurn;
}

// Words the turn shows, streamed in one paragraph, and whether the first of them opened it.
interface StreamedWords {
  words: string;
  opened: boolean;
}

// The answer without `streamed`, the last words it shows: their text, and the paragraph break the first of them
// opened, which `appendAnswer` adds after text that does not end in white space.
function withoutWords(answer: string, { words, opened }: StreamedWords): string {
  const kept = answer.slice(0, answer.length - words.length);
  return opened && kept.endsWith('\n\n') ? kept.slice(0, -2) : kept;
}

// The turn without `streamed`. A call the model asked for after those words stays in the turn, as one whose card the
// visitor stopped, so its `answerBefore` moves back to the end of the answer left.
function withoutStreamed(turn: ChatTurn, streamed: StreamedWords[]): ChatTurn {
  const answer = streamed.reduceRight(withoutWords, turn.answer);
  const tools = turn.tools.map((activity) => (activity.answerBefore !== undefined
    && activity.answerBefore > answer.length ? { ...activity, answerBefore: answer.length } : activity));
  return { ...turn, answer, tools };
}

// Writes the conversation's progress into the last turn, as the answer streams and the tools run. The
// words the model writes after a tool call start a paragraph of their own: `appendAnswer` joins them after
// the same tool calls as the answer guard does, so the guard reads the answer as the turn shows it. A run's first
// words open one too, since a run that continues a turn answers the results it ends on. A call the visitor approved
// on a card keeps its activity, which the card opened, and a call that starts writes itself into its activity, so the
// row shows the call that runs. The words since the last answer the conversation saved belong to an answer it does not
// hold: once a run that fails or stops kept a message, its turn loses them, and shows what the model reads.
export function lastTurnHooks(updateTurn: UpdateTurn, guard: ChatGuard): TurnHooks {
  let newStep = true;
  let unsettled: StreamedWords[] = [];
  let lastSettled: StreamedWords[] = [];
  const callShown = () => {
    newStep = true;
  };
  const settle = () => {
    lastSettled = unsettled;
    unsettled = [];
  };
  const withoutUnsettled = (turn: ChatTurn): ChatTurn => withoutStreamed(turn, unsettled);
  return {
    callShown,
    settle,
    unsettle: () => {
      unsettled = [...lastSettled, ...unsettled];
      lastSettled = [];
    },
    withoutUnsettled,
    onText: (delta) => {
      const last = unsettled.at(-1);
      if (newStep || !last) {
        unsettled.push({ words: delta, opened: newStep });
      } else {
        last.words += delta;
      }
      const opensStep = newStep;
      newStep = false;
      updateTurn((turn) => ({ ...turn, answer: appendAnswer(turn.answer, delta, opensStep) }));
    },
    onToolCall: (call) => {
      callShown();
      updateTurn((turn) => withActivity(turn, call, (activity) => ({ ...activity, call, result: null }),
        guard.toolVisible(call.name)));
    },
    onToolResult: (call, result) => updateTurn((turn) => ({
      ...turn, tools: turn.tools.map((activity) => (activity.call.id === call.id ? { ...activity, result } : activity)),
    })),
    takeBackText: () => {
      const taken = unsettled;
      unsettled = [];
      return (turn) => withoutStreamed(turn, taken);
    },
  };
}

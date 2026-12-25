// The conversation of a chat module. Empty, it shows its heading, under the wallet's ring in the full page
// mode, then the connection step and the suggested questions. Then each turn shows the visitor's question with
// its files, the site's tools as they run, the answer as it streams and the site's own result cards, and the last
// answer's error comes with a way to ask again, or, for a TensorPass account without a plan, the offer to
// subscribe. On a site with a site key, the free answers left show under the last answer, and the invitation to sign
// in once they ended (FreeAnswers.tsx), which takes the place of the error of an answer the end of the free answers
// stopped. The view follows the answer down while the visitor stays at the bottom.

import { useEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import { useAiConnect } from '../../AiConnectProvider.tsx';
import { ConnectRing } from '../../ConnectRing.tsx';
import { useFocusHandoff } from '../useFocusHandoff.ts';
import type { PreparedAttachment } from '@tensorpass/aiconnect/attachments';
import type { ChatTurn } from '../../useAiChat.ts';
import { QuestionAttachments } from './attachments/AttachmentRows.tsx';
import { ConnectStep } from './ConnectStep.tsx';
import { freeEnded, FreeInvitation, FreeLeft } from './FreeAnswers.tsx';
import { offersPlan, PlanOffer } from './PlanOffer.tsx';
import { useActionAttribute } from './moduleAnalytics.ts';
import { ArrowIcon } from './icons.tsx';
import { TurnBody } from './TurnBody.tsx';
import type { TurnView } from './TurnBody.tsx';
import { endedFree } from './useModuleChat.ts';
import type { ModuleChat } from './useModuleChat.ts';

// How close to the bottom, in pixels, the visitor counts as following the answer.
const FOLLOW_DISTANCE = 56;

interface QuestionProps {
  text: string;
  attachments?: PreparedAttachment[];
  // The images and pages the answering model did not read.
  unread?: number;
}

function Question({ text, attachments, unread }: QuestionProps) {
  const { moduleMessages, state } = useAiConnect();
  const account = state.status === 'connected' ? state.providerName : '';
  return (
    <>
      {attachments?.length ? <QuestionAttachments attachments={attachments} /> : null}
      {text ? (
        <p className="aic-question" dir="auto">
          <span className="aic-visually-hidden">{moduleMessages.question}: </span>{text}
        </p>
      ) : null}
      {unread ? (
        <p className="aic-unread">
          {moduleMessages.unreadPages.replaceAll('{count}', String(unread)).replaceAll('{account}', account)}
        </p>
      ) : null}
    </>
  );
}

interface EmptyConversationProps {
  intro: string;
  suggestions?: string[];
  onPick: (question: string) => void;
}

export function Suggestions({ items, onPick }: { items?: string[]; onPick: (question: string) => void }) {
  const { moduleMessages } = useAiConnect();
  const tracking = useActionAttribute('suggestion');
  // A question picked takes the questions away, and the field gets the focus.
  const handoff = useFocusHandoff<HTMLButtonElement>();
  if (!items?.length) {
    return null;
  }
  return (
    <ul className="aic-suggestions" aria-label={moduleMessages.suggestionsLabel}>
      {items.map((question) => (
        <li key={question}>
          <button ref={handoff} type="button" className="aic-suggestion" onClick={() => onPick(question)}
            {...tracking}>
            <span>{question}</span><ArrowIcon />
          </button>
        </li>
      ))}
    </ul>
  );
}

// The empty conversation. The compact connection step comes before the suggested questions, so its buttons show
// without scrolling in a popup on a laptop's screen (1366 by 657 pixels of page). The step appears once the first
// wallet check ends, and the questions with it, so they never move down when the step arrives; until then the
// heading shows alone, as it does in a page rendered on the server.
function EmptyConversation({ intro, suggestions, onPick }: EmptyConversationProps) {
  const { state } = useAiConnect();
  return (
    <div className="aic-empty">
      <div className="aic-empty-ring"><ConnectRing live={false} /></div>
      <h3 className="aic-intro">{intro}</h3>
      {state.status === 'checking' ? null : (
        <>
          <ConnectStep pending={false} compact />
          <Suggestions items={suggestions} onPick={onPick} />
        </>
      )}
    </div>
  );
}

// The last answer's error and Try again, which asks again and takes the error away; the field gets the focus.
export function AnswerError({ error, onRetry }: { error: string; onRetry: () => void }) {
  const { moduleMessages } = useAiConnect();
  const handoff = useFocusHandoff<HTMLButtonElement>();
  return (
    <div className="aic-error" role="alert">
      <p>{error}</p>
      <button ref={handoff} type="button" className="aic-text-button" onClick={onRetry}>{moduleMessages.retry}</button>
    </div>
  );
}

// Keeps the log scrolled to its end while the visitor reads at the bottom, and lets them scroll up.
// An empty conversation stays at its top, where its heading is.
function useFollowAnswer(logRef: RefObject<HTMLDivElement | null>, chat: ModuleChat) {
  const following = useRef(true);
  const asked = chat.turns.length + (chat.pendingQuestion ? 1 : 0);
  useEffect(() => {
    following.current = true;
  }, [asked]);
  useEffect(() => {
    const log = logRef.current;
    if (log && asked > 0 && following.current) {
      log.scrollTop = log.scrollHeight;
    }
  });
  return () => {
    const log = logRef.current;
    if (log) {
      following.current = log.scrollHeight - log.scrollTop - log.clientHeight < FOLLOW_DISTANCE;
    }
  };
}

// Marks the log with `data-scrolls` while it overflows, which no CSS selector can tell, for the inline chat's rule in
// forms.css. The log's parts are observed beside it, since they grow without resizing the log.
function useScrollsMark(logRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const log = logRef.current;
    if (!log) {
      return undefined;
    }
    const sizes = new ResizeObserver(() => {
      log.toggleAttribute('data-scrolls', log.scrollHeight > log.clientHeight);
    });
    // Observing a box measures the log once more, so a part that comes or goes counts at once.
    const observeParts = () => {
      sizes.disconnect();
      [log, ...log.children].forEach((box) => sizes.observe(box));
    };
    const parts = new MutationObserver(observeParts);
    parts.observe(log, { childList: true });
    observeParts();
    return () => {
      parts.disconnect();
      sizes.disconnect();
    };
  }, [logRef]);
}

// For each turn, every file the visitor added up to it, oldest first.
export function attachmentsSoFar(turns: ChatTurn[]): PreparedAttachment[][] {
  const added: PreparedAttachment[] = [];
  return turns.map((turn) => {
    added.push(...(turn.attachments ?? []));
    return [...added];
  });
}

export interface ConversationProps extends TurnView {
  chat: ModuleChat;
  intro: string;
  suggestions?: string[];
}

export function Conversation({ chat, intro, suggestions, ...view }: ConversationProps) {
  const { state } = useAiConnect();
  const offersPlans = offersPlan(chat.refusal, state);
  const invites = chat.turns.length > 0 && !chat.pendingQuestion && freeEnded(state);
  const logRef = useRef<HTMLDivElement>(null);
  const onScroll = useFollowAnswer(logRef, chat);
  useScrollsMark(logRef);
  const attachments = useMemo(() => attachmentsSoFar(chat.turns), [chat.turns]);
  const empty = chat.turns.length === 0 && !chat.pendingQuestion;
  return (
    <div ref={logRef} className="aic-log" role="log" aria-busy={chat.busy} onScroll={onScroll}>
      {empty ? <EmptyConversation intro={intro} suggestions={suggestions} onPick={chat.ask} /> : null}
      <ol className="aic-turns">
        {chat.turns.map((turn, index) => (
          <li key={index} className="aic-turn">
            <Question text={turn.question} attachments={turn.attachments} unread={turn.unread} />
            <TurnBody turn={turn} view={view} stopped={Boolean(turn.stopped)} linkAllowed={chat.linkAllowed}
              live={chat.busy && index === chat.turns.length - 1} attachments={attachments[index]} />
          </li>
        ))}
        {chat.pendingQuestion ? (
          <li className="aic-turn">
            <Question text={chat.pendingQuestion.text} attachments={chat.pendingQuestion.attachments} />
            <ConnectStep pending />
          </li>
        ) : null}
      </ol>
      {chat.turns.length > 0 && !chat.busy && !chat.pendingQuestion ? <FreeLeft /> : null}
      {invites ? <FreeInvitation /> : null}
      {offersPlans ? <PlanOffer onActive={chat.retry} weekUsed={chat.refusal === 'free_week_used'} /> : null}
      {chat.error && !offersPlans && !(invites && endedFree(chat.refusal)) ? (
        <AnswerError error={chat.error} onRetry={chat.retry} />
      ) : null}
    </div>
  );
}

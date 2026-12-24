// A search bar that answers. The visitor types or dictates a question in the site's search bar, and the
// answer streams in a card under it, with the tools it ran, the site's own result cards and the account
// that answers. The site's own line and the TensorPass credit, when the site gives them, close the module.
// Each search starts a new conversation; Escape or the bar's clear button empties the bar and the answer, and so does
// the end of the sign in that answered it.

import { useCallback, useId, useRef } from 'react';
import type { FormEvent, KeyboardEvent, RefObject } from 'react';
import { useAiConnect } from '../AiConnectProvider.tsx';
import { useSignInEnd } from '../useAiChat.ts';
import { fieldDirection } from './fieldDirection.ts';
import { isImeKey } from './inputMethod.ts';
import { ModuleField } from './useFocusHandoff.ts';
import { AccountBadge } from './parts/AccountBadge.tsx';
import { AccountMenu } from './parts/AccountMenu.tsx';
import { ApprovalAlert } from './parts/ApprovalAlert.tsx';
import { StopButton } from './parts/Composer.tsx';
import { DictationBar } from './parts/dictation/DictationBar.tsx';
import { MicButton, useVoiceAvailable } from './parts/dictation/MicButton.tsx';
import { useDictation } from './parts/dictation/useDictation.ts';
import { ConnectStep } from './parts/ConnectStep.tsx';
import { AnswerError, Suggestions } from './parts/Conversation.tsx';
import { ArrowIcon, CloseIcon, SearchIcon } from './parts/icons.tsx';
import { ModuleAnalytics } from './parts/moduleAnalytics.ts';
import { moduleClass } from './parts/moduleClass.ts';
import { ModuleFoot } from './parts/ModuleFoot.tsx';
import { offersPlan, PlanOffer } from './parts/PlanOffer.tsx';
import { TurnBody } from './parts/TurnBody.tsx';
import type { TurnView } from './parts/TurnBody.tsx';
import { useDraftText } from './parts/useDraftText.ts';
import { useModuleChat } from './parts/useModuleChat.ts';
import { useModuleHandle } from './parts/useModuleHandle.ts';
import type { ModuleChat } from './parts/useModuleChat.ts';
import type { AiModuleProps } from './types.ts';

export type AiSearchProps = Omit<AiModuleProps, 'title' | 'intro'>;

// The answer's card: the answer, or the connection step while the question waits for it, then the
// account that answers once the visitor's AI is connected, with the account menu, which opens upward.
function SearchResult(view: TurnView & { chat: ModuleChat }) {
  const { chat } = view;
  const { state } = useAiConnect();
  const offersPlans = offersPlan(chat.refusal, state);
  const turn = chat.turns.at(-1);
  if (!turn && !chat.pendingQuestion) {
    return null;
  }
  return (
    <div className="aic-search-result" role="region" aria-live="polite" aria-busy={chat.busy}>
      {turn ? (
        <TurnBody turn={turn} view={view} live={chat.busy} stopped={Boolean(turn.stopped)}
          linkAllowed={chat.linkAllowed} attachments={turn.attachments ?? []} />
      ) : <ConnectStep pending compact />}
      {offersPlans ? <PlanOffer onActive={chat.retry} /> : null}
      {chat.error && !offersPlans ? <AnswerError error={chat.error} onRetry={chat.retry} /> : null}
      {state.status === 'connected' ? (
        <footer className="aic-search-foot"><AccountBadge live={chat.busy} /><AccountMenu placement="above" /></footer>
      ) : null}
    </div>
  );
}

// useSearchBar holds the search bar's text and its keys. Enter searches and starts a new conversation, and Escape or
// the clear button empties the bar and the answer. The bar's question goes with the sign in that ends, as its answer
// does, so the next visitor of the tab does not search it again with their own account.
function useSearchBar(chat: ModuleChat) {
  const [text, setText] = useDraftText(chat.draft);
  useSignInEnd(useCallback(() => setText(''), [setText]));
  const search = (question: string) => {
    setText(question);
    chat.reset();
    chat.ask(question);
  };
  const clear = () => {
    setText('');
    chat.reset();
  };
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim()) {
      search(text);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // An input method's Escape drops the word being written, and the bar keeps the rest.
    if (event.key === 'Escape' && text && !isImeKey(event.nativeEvent)) {
      event.preventDefault();
      clear();
    }
  };
  return { text, setText, search, clear, onSubmit, onKeyDown };
}

type SearchBarProps = Pick<AiSearchProps, 'placeholder' | 'analytics'> & {
  bar: ReturnType<typeof useSearchBar>;
  input: RefObject<HTMLInputElement | null>;
  chat: ModuleChat;
  started: boolean;
  voice: boolean;
};

// The field with its buttons: clear once there is something to clear, which hands the field back
// for the next question, then send, or Stop while the answer streams. A dictation that fails says why under
// the bar, so the bar keeps its place on the site's page.
function SearchBar({ bar, input, chat, started, placeholder, analytics, voice }: SearchBarProps) {
  const { moduleMessages } = useAiConnect();
  const inputId = useId();
  const sendTracking = analytics ? { 'data-analytics': `${analytics}-send` } : {};
  const dictation = useDictation(chat.dictation, (words) => {
    bar.setText((current) => [current.trimEnd(), words].filter(Boolean).join(' '));
  });
  const voiceOn = useVoiceAvailable(chat.dictation, voice);
  const clear = () => {
    bar.clear();
    input.current?.focus();
  };
  if (dictation.status !== 'idle') {
    return (
      <form className="aic-search-bar" role="search" data-dictating onSubmit={(event) => event.preventDefault()}>
        <DictationBar dictation={dictation} />
      </form>
    );
  }
  return (
    <>
      <form className="aic-search-bar" role="search" onSubmit={bar.onSubmit}>
        <label htmlFor={inputId} className="aic-visually-hidden">{moduleMessages.searchLabel}</label>
        <SearchIcon />
        <input ref={input} id={inputId} className="aic-search-input" type="search" enterKeyHint="search"
          autoComplete="off" dir={fieldDirection(bar.text)} value={bar.text}
          placeholder={placeholder ?? moduleMessages.searchPlaceholder}
          onKeyDown={bar.onKeyDown} onChange={(event) => bar.setText(event.target.value)} />
        {(bar.text || started) && !chat.busy ? (
          <button type="button" className="aic-search-clear" onClick={clear} aria-label={moduleMessages.clear}>
            <CloseIcon />
          </button>
        ) : null}
        {voiceOn && !chat.busy ? <MicButton onClick={() => void dictation.start()} /> : null}
        {chat.busy ? <StopButton onStop={chat.stop} /> : (
          <button type="submit" className="aic-send" disabled={!bar.text.trim()} aria-label={moduleMessages.send}
            {...sendTracking}>
            <ArrowIcon />
          </button>
        )}
      </form>
      {dictation.error ? <p className="aic-composer-note" role="alert">{dictation.error}</p> : null}
    </>
  );
}

export function AiSearch({ ref, ...props }: AiSearchProps) {
  const { moduleMessages } = useAiConnect();
  // A search answers one question at a time, so it keeps none across pages, even from props spread in for a chat.
  const chat = useModuleChat({ ...props, variant: null });
  const bar = useSearchBar(chat);
  // The search field, which the module's controls hand the focus to when they leave.
  const input = useRef<HTMLInputElement>(null);
  useModuleHandle(ref, bar.search);
  const started = chat.turns.length > 0 || Boolean(chat.pendingQuestion);
  return (
    <ModuleAnalytics.Provider value={props.analytics}>
      <ModuleField.Provider value={input}>
        <div className={moduleClass('search', props.className)} dir={moduleMessages.dir}>
          <SearchBar bar={bar} input={input} chat={chat} started={started} placeholder={props.placeholder}
            analytics={props.analytics} voice={Boolean(props.attachments) && props.attachments?.voice !== false} />
          {started ? (
            <SearchResult chat={chat} toolLabels={props.toolLabels} renderToolResults={props.renderToolResults}
              approvalDetails={props.approvalDetails} />
          ) : <Suggestions items={props.suggestions} onPick={bar.search} />}
          {props.approval ? <ApprovalAlert chat={chat} labels={props.toolLabels} /> : null}
          <ModuleFoot credit={props.credit}>{props.footer}</ModuleFoot>
        </div>
      </ModuleField.Provider>
    </ModuleAnalytics.Provider>
  );
}

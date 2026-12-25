// The visitor's question box: it grows with the text, sends with Enter on a computer (Shift and Enter add a line)
// and with its send button on a touch screen, whose Return key adds a line, and turns its send button into Stop
// while the answer streams. When the site takes attachments, it shows the question's files above the text, takes
// files pasted into it, and offers the attach button; when the site takes voice, its microphone button turns the box
// into the dictation bar, whose transcript lands in the text. A question a hand over carried to the page comes in as
// its text, for the visitor to send. While a question asked before the connection waits for it, Send stays held and
// the next question stays in the box.

import { useEffect } from 'react';
import type { ChangeEvent, ClipboardEvent, FormEvent, KeyboardEvent, RefObject } from 'react';
import type { Dictation, ReadableParts } from '@tensorpass/aiconnect';
import type { PreparedAttachment } from '@tensorpass/aiconnect/attachments';
import { useModuleCopy } from '../../ModuleCopyContext.ts';
import { fieldDirection } from '../fieldDirection.ts';
import { isImeKey } from '../inputMethod.ts';
import { COARSE_POINTER, useMediaQuery } from '../mediaQuery.ts';
import { useFocusHandoff } from '../useFocusHandoff.ts';
import { AttachButton } from './attachments/AttachButton.tsx';
import { ComposerAttachments } from './attachments/AttachmentRows.tsx';
import type { Attachments } from './attachments/useAttachments.ts';
import { DictationBar } from './dictation/DictationBar.tsx';
import { MicButton, useVoiceAvailable } from './dictation/MicButton.tsx';
import { useDictation } from './dictation/useDictation.ts';
import { SendIcon } from './icons.tsx';
import { useActionAttribute } from './moduleAnalytics.ts';
import { useDraftText } from './useDraftText.ts';

export interface ComposerProps {
  busy: boolean;
  // A question waits for the connection (`ModuleChat.pendingQuestion`). Sending another would take its place.
  held?: boolean;
  placeholder: string;
  onSend: (question: string, attachments: PreparedAttachment[]) => void;
  onStop: () => void;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  // The question's files, when the site takes attachments.
  attachments?: Attachments;
  reads?: ReadableParts;
  // The name of the account that answers, for the note on a file it does not read.
  account?: string;
  // The account's dictation, and whether the site takes voice.
  dictation?: Dictation | null;
  voice?: boolean;
  // The question a hand over carried to the page (`ModuleChat.draft`).
  draft?: string;
}

// The tallest the box grows before it scrolls, in pixels.
const MAX_FIELD_HEIGHT = 168;

// Fits the box to its text, rounded up to a whole pixel so a single line never shows a scrollbar, and
// lets it scroll once the text is taller than the box may grow. `data-scrolls` tells forms.css so.
export function fitHeight(field: HTMLTextAreaElement | null): void {
  if (!field) {
    return;
  }
  field.style.height = 'auto';
  const needed = Math.ceil(field.scrollHeight);
  field.style.height = `${Math.min(needed, MAX_FIELD_HEIGHT)}px`;
  const scrolls = needed > MAX_FIELD_HEIGHT;
  field.style.overflowY = scrolls ? 'auto' : 'hidden';
  field.toggleAttribute('data-scrolls', scrolls);
}

// Stop leaves when the answer ends, whether the visitor stopped it or it ended on its own, and Send takes its
// place. A Stop that held the focus hands it to the module's field.
export function StopButton({ onStop }: { onStop: () => void }) {
  const { moduleMessages } = useModuleCopy();
  const handoff = useFocusHandoff<HTMLButtonElement>();
  return (
    <button ref={handoff} type="button" className="aic-stop" onClick={onStop}>
      <i aria-hidden="true" />{moduleMessages.stop}
    </button>
  );
}

type QuestionTextOptions = Pick<ComposerProps, 'busy' | 'held' | 'onSend' | 'fieldRef' | 'attachments' | 'draft'>;

// The text of the question box and its keys: on a computer Enter sends unless an answer is streaming, a question
// waits for the connection or a file is still read, and the box shrinks back once the question is sent. On a touch
// screen the keyboard works as in a messaging app: Return adds a line and the send button sends. A dictation's
// transcript joins the text.
function useQuestionText({ busy, held, onSend, fieldRef, attachments, draft = '' }: QuestionTextOptions) {
  const [text, setText] = useDraftText(draft);
  const touch = useMediaQuery(COARSE_POINTER);
  // A draft takes the height of its text, as a typed question does.
  useEffect(() => {
    if (draft) {
      fitHeight(fieldRef.current);
    }
  }, [draft, fieldRef]);
  const ready = attachments?.ready ?? [];
  const canSend = !busy && !held && !attachments?.reading && (Boolean(text.trim()) || ready.length > 0);
  const submit = () => {
    if (!canSend) {
      return;
    }
    onSend(text, ready);
    setText('');
    attachments?.clear();
    if (fieldRef.current) {
      fieldRef.current.style.height = '';
      fieldRef.current.style.overflowY = '';
      fieldRef.current.removeAttribute('data-scrolls');
    }
  };
  return {
    text,
    canSend,
    // The label of the keyboard's Return key: Send where it sends, a new line on a touch screen.
    enterKeyHint: touch ? 'enter' as const : 'send' as const,
    insert: (words: string) => setText((current) => [current.trimEnd(), words].filter(Boolean).join(' ')),
    onChange: (event: ChangeEvent<HTMLTextAreaElement>) => {
      setText(event.target.value);
      fitHeight(event.target);
    },
    onSubmit: (event: FormEvent) => {
      event.preventDefault();
      submit();
    },
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => {
      // Shift and Enter add a line, an input method's Enter confirms the word being written, and on a touch screen
      // Return adds a line.
      if (event.key === 'Enter' && !event.shiftKey && !touch && !isImeKey(event.nativeEvent)) {
        event.preventDefault();
        submit();
      }
    },
  };
}

// Files pasted into the box join the question; the pasted text, if any, goes in the box as usual.
function pasteHandler(attachments: Attachments | undefined) {
  return (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (!attachments || files.length === 0) {
      return;
    }
    attachments.add(files);
    if (!event.clipboardData.types.includes('text/plain')) {
      event.preventDefault();
    }
  };
}

export function Composer(props: ComposerProps) {
  const { busy, placeholder, onStop, fieldRef, attachments, reads, account = '', dictation } = props;
  const { moduleMessages } = useModuleCopy();
  const question = useQuestionText(props);
  const voice = useDictation(dictation ?? null, question.insert);
  const voiceOn = useVoiceAvailable(dictation, props.voice);
  const tracking = useActionAttribute('send');
  const dictating = voice.status !== 'idle';
  // Back from the dictation bar, the box takes the height of its text. The bar hands the focus it held to the box.
  useEffect(() => {
    if (!dictating && fieldRef.current?.value) {
      fitHeight(fieldRef.current);
    }
  }, [dictating, fieldRef]);
  const note = attachments?.note ?? voice.error;
  return (
    <form className="aic-composer" onSubmit={question.onSubmit}>
      {note ? <p className="aic-composer-note" role="alert">{note}</p> : null}
      <div className="aic-field" data-dictating={dictating || undefined}>
        {attachments && reads ? (
          <ComposerAttachments attachments={attachments} reads={reads} account={account} />
        ) : null}
        {dictating ? <DictationBar dictation={voice} /> : (
          <>
            {attachments?.policy ? <AttachButton policy={attachments.policy} onFiles={attachments.add} /> : null}
            <textarea ref={fieldRef} className="aic-field-input" name="question" rows={1}
              dir={fieldDirection(question.text)} enterKeyHint={question.enterKeyHint} value={question.text}
              placeholder={placeholder} aria-label={placeholder}
              onKeyDown={question.onKeyDown} onChange={question.onChange} onPaste={pasteHandler(attachments)} />
            {voiceOn && !busy ? <MicButton onClick={() => void voice.start()} /> : null}
            {busy ? <StopButton onStop={onStop} /> : (
              <button type="submit" className="aic-send" disabled={!question.canSend} aria-label={moduleMessages.send}
                {...tracking}>
                <SendIcon />
              </button>
            )}
          </>
        )}
      </div>
    </form>
  );
}

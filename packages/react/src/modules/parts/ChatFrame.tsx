// The frame every chat module shares: a header with the module's title, the account that answers
// and its buttons, the account menu beside the close button among them, then the conversation, then the
// question box, then the site's own line and the TensorPass credit when the site gives them. When the site
// takes attachments, files dropped anywhere on the frame join the question. The text and the files of a question not
// sent yet go as the sign in that answered the chat ends, as the chat does (useAiChat.ts), so the next visitor of the
// tab does not send them with their own account.

import { useCallback, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { attachmentsOn } from '@tensorpass/aiconnect/attachments';
import { useAiConnect } from '../../AiConnectProvider.tsx';
import { useSignInEnd } from '../../useAiChat.ts';
import { pointsByTouch } from '../mediaQuery.ts';
import { ALWAYS_SHOWN, ModuleLayer } from '../moduleLayer.ts';
import type { ModuleLayerState } from '../moduleLayer.ts';
import { ModuleField } from '../useFocusHandoff.ts';
import type { AiModuleProps } from '../types.ts';
import { AccountBadge } from './AccountBadge.tsx';
import { AccountMenu } from './AccountMenu.tsx';
import { ApprovalAlert } from './ApprovalAlert.tsx';
import { DropZone } from './attachments/DropZone.tsx';
import { useAttachments } from './attachments/useAttachments.ts';
import { Composer } from './Composer.tsx';
import { Conversation } from './Conversation.tsx';
import { CloseIcon, NewChatIcon } from './icons.tsx';
import { ModuleAnalytics } from './moduleAnalytics.ts';
import { ModuleFoot } from './ModuleFoot.tsx';
import type { ModuleChat } from './useModuleChat.ts';

export interface ChatFrameProps {
  module: AiModuleProps;
  chat: ModuleChat;
  title: string;
  titleId: string;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  onClose?: () => void;
  // The layer of a module that floats over the page, which hides with the conversation still mounted.
  layer?: ModuleLayerState;
}

function RoundButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="aic-round" aria-label={label} title={label} onClick={onClick}>{children}</button>
  );
}

function FrameHeader({ chat, title, titleId, onClose, fieldRef }: Omit<ChatFrameProps, 'module'>) {
  const { moduleMessages } = useAiConnect();
  const started = chat.turns.length > 0 || Boolean(chat.pendingQuestion);
  // New chat takes its own button out of the header, so the focus moves to the question box. On a touch
  // screen the box stays unfocused, since focusing it there opens the keyboard before the visitor asks.
  const reset = () => {
    chat.reset();
    if (!pointsByTouch()) {
      fieldRef.current?.focus();
    }
  };
  return (
    <header className="aic-head">
      <div className="aic-head-text">
        <h2 id={titleId} className="aic-head-title">{title}</h2>
        <AccountBadge live={chat.busy} />
      </div>
      {started ? (
        <RoundButton label={moduleMessages.newChat} onClick={reset}><NewChatIcon /></RoundButton>
      ) : null}
      <AccountMenu />
      {onClose ? <RoundButton label={moduleMessages.close} onClick={onClose}><CloseIcon /></RoundButton> : null}
    </header>
  );
}

export function ChatFrame({ module, chat, fieldRef, layer = ALWAYS_SHOWN, ...header }: ChatFrameProps) {
  const { moduleMessages, state } = useAiConnect();
  const account = state.status === 'connected' ? state.providerName : '';
  const policy = module.attachments;
  const attachments = useAttachments(attachmentsOn(policy) ? policy : undefined);
  // The question box starts again, with its text and its dictation, under a key each sign in that ends changes.
  const [box, setBox] = useState(0);
  const { clear } = attachments;
  useSignInEnd(useCallback(() => {
    clear();
    setBox((count) => count + 1);
  }, [clear]));
  return (
    <ModuleAnalytics.Provider value={module.analytics}>
      <ModuleLayer.Provider value={layer}>
        <ModuleField.Provider value={fieldRef}>
          <DropZone policy={attachments.policy} onFiles={attachments.add}>
            <FrameHeader chat={chat} fieldRef={fieldRef} {...header} />
            <Conversation chat={chat} intro={module.intro ?? moduleMessages.intro} suggestions={module.suggestions}
              toolLabels={module.toolLabels} renderToolResults={module.renderToolResults}
              approvalDetails={module.approvalDetails} />
            {module.approval ? <ApprovalAlert chat={chat} labels={module.toolLabels} /> : null}
            <Composer key={box} busy={chat.busy} held={Boolean(chat.pendingQuestion)}
              placeholder={module.placeholder ?? moduleMessages.placeholder} onSend={chat.ask}
              onStop={chat.stop} fieldRef={fieldRef} attachments={attachments.policy ? attachments : undefined}
              reads={chat.reads} account={account} dictation={chat.dictation}
              voice={Boolean(policy) && policy?.voice !== false} draft={chat.draft} />
            <ModuleFoot credit={module.credit}>{module.footer}</ModuleFoot>
          </DropZone>
        </ModuleField.Provider>
      </ModuleLayer.Provider>
    </ModuleAnalytics.Provider>
  );
}

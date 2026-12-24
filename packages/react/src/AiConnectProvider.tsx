// Holds the AiConnect client for a React tree, the copy of the connect window and of the interface
// modules in the page's language, and renders the connect window when it is open. It supplies
// ModuleCopyContext, where the modules' conversation parts read their copy. It also forgets the conversations the
// tab kept for a web sign in that ended, on whichever page sees it end, whatever chat the page shows
// (savedConversation.ts).

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { AiConnect, ConnectionState } from '@tensorpass/aiconnect';
import { ConnectModal } from './ConnectModal.tsx';
import { builtInFailureMessages, builtInMessages, failureCopyOf } from './messages.ts';
import type { FailureMessages, Locale, ModuleMessages, PickerMessages } from './messages.ts';
import { ModuleCopyContext, moduleCopyOf } from './ModuleCopyContext.ts';
import { forgetEndedSignIns } from './savedConversation.ts';
import { builtInWebMessages, webCopyOf } from './webAccountMessages.ts';
import type { WebAccountMessages } from './webAccountMessages.ts';

interface AiConnectContextValue {
  client: AiConnect;
  state: ConnectionState;
  // The page's language, which also formats prices and numbers.
  locale: Locale;
  messages: PickerMessages;
  moduleMessages: ModuleMessages;
  webMessages: WebAccountMessages;
  failureMessages: FailureMessages;
  isPickerOpen: boolean;
  openPicker: () => void;
  closePicker: () => void;
}

const AiConnectContext = createContext<AiConnectContextValue | null>(null);

// The server cannot see the visitor's wallet, so the page hydrates checking and shows the
// connection right after.
const SERVER_STATE: ConnectionState = { status: 'checking' };

export interface AiConnectProviderProps {
  client: AiConnect;
  locale?: Locale;
  messages?: PickerMessages;
  moduleMessages?: ModuleMessages;
  // The words of the web accounts' sign ins, laid over the built in ones of the page's language (webCopyOf).
  webMessages?: WebAccountMessages;
  // The words of each failure, laid over the built in ones of the page's language (failureCopyOf).
  failureMessages?: FailureMessages;
  children: ReactNode;
}

export function AiConnectProvider(props: AiConnectProviderProps) {
  const { client, locale = 'en', messages, moduleMessages, webMessages, failureMessages, children } = props;
  const state = useSyncExternalStore(
    (listener) => client.subscribe(listener),
    () => client.state,
    () => SERVER_STATE,
  );
  const [isPickerOpen, setPickerOpen] = useState(false);
  const openPicker = useCallback(() => setPickerOpen(true), []);
  const closePicker = useCallback(() => setPickerOpen(false), []);

  // The window closes once the wallet connects the site.
  useEffect(() => client.subscribe((next) => {
    if (next.status === 'connected') {
      setPickerOpen(false);
    }
  }), [client]);

  // Forgets the tab's conversations of a web sign in that ended: signed out on this page or in another tab, ended by
  // its provider, or replaced by another sign in. A page that loads after it ended reads the state it starts with.
  useEffect(() => {
    const forgetEnded = (next: ConnectionState) => forgetEndedSignIns(next, client.webAccounts);
    forgetEnded(client.state);
    return client.subscribe(forgetEnded);
  }, [client]);

  // The copy's locale is a code the modules ship, English for any other, so the picker, the web accounts and the
  // failures read their words in the same language as the modules.
  const copy = useMemo(() => moduleCopyOf(locale, moduleMessages), [locale, moduleMessages]);
  const shipped = copy.locale;
  const value = useMemo(() => ({
    client,
    state,
    ...copy,
    messages: messages ?? builtInMessages[shipped],
    webMessages: webMessages ? webCopyOf(shipped, webMessages) : builtInWebMessages[shipped],
    failureMessages: failureMessages ? failureCopyOf(shipped, failureMessages) : builtInFailureMessages[shipped],
    isPickerOpen,
    openPicker,
    closePicker,
  }), [client, state, copy, shipped, messages, webMessages, failureMessages, isPickerOpen, openPicker, closePicker]);

  return (
    <ModuleCopyContext.Provider value={copy}>
      <AiConnectContext.Provider value={value}>
        {children}
        {isPickerOpen ? <ConnectModal /> : null}
      </AiConnectContext.Provider>
    </ModuleCopyContext.Provider>
  );
}

export function useAiConnect(): AiConnectContextValue {
  const value = useContext(AiConnectContext);
  if (!value) {
    throw new Error('useAiConnect must be used inside AiConnectProvider');
  }
  return value;
}

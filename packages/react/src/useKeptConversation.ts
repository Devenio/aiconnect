// What `useAiChat` does with the conversation every chat keeps for the rest of the tab's visit
// (savedConversation.ts): the key, read once as the chat starts; taking back what an earlier page kept once an AI
// answers the page; keeping the conversation each time an answer ends, at once each time a running answer writes into
// it (runRecord.ts), and as the page goes; and forgetting it when the page loses the AI it had. An answer that runs as
// the page goes, or as the chat leaves it, is kept as stopped with the calls and results it saved, so the next page's
// model reads what the tools did.
//
// A page forgets the conversation only once it was connected during this visit and then lost the connection, as when
// the visitor signs out of a web account or disconnects the site in the wallet. A page that has not connected yet keeps
// it, whatever it answers until then: a locked wallet answers `disconnected` until the visitor unlocks it, and an
// Android phone answers `noWallet` until the TensorPass app answers the page. New chat forgets it too.
//
// A web account's conversation is kept with its sign in, and a page another sign in answers forgets it in place of
// taking it back, whatever account it is (savedConversation.ts). A chat that still shows the turns of a sign in that
// ended keeps them for no one, since written with the next sign in they would reach that sign in's next page. Such a
// chat starts again as it sees the end of the sign in (`useSignInEnd`, useAiChat.ts), and this rule holds until then.
// The wallet that starts answering beside the account goes on with the conversation without the chat starting again,
// so the chat keeps it for the wallet at once: once the visitor signs out of the account, the wallet answers alone and
// the tab keeps the conversation for it.
//
// TensorPass's free answers, which `answeringState` names as the TensorPass account, keep their own conversation,
// marked `free`. A page they answer takes back only theirs and leaves another account's for that account to take back
// once it connects, as on the Android phone above. Once a wallet or an account connected the page during this visit,
// they keep nothing until New chat, since the turns on the page are that account's. Their end forgets nothing, so a
// sign in on that page goes on with the conversation.
//
// A chat whose tool source can resume a call (`ToolSource.resume`) takes the calls of the last answer back waiting for
// their result, for the chat to ask the source for them (chatRun.ts); any other chat gives them the interrupted result.
// The source finds the task of a call under the id of the conversation (`conversationId`), which the chat draws as the
// conversation starts, keeps with it and takes back with it. New chat draws another one, and forgetting the
// conversation drops the tasks the tab kept under its id.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { answeringState, createChatGuard, forgetConversationTasks } from '@tensorpass/aiconnect';
import type { AiConnect, ChatGuard, ChatMessage, ConnectionState, GuardPolicy } from '@tensorpass/aiconnect';
import {
  belongsTo, claimConversation, conversationKey, forgetSaved, keptConversation, newConversationId, readConversation,
  webSignInOf, writeConversation,
} from './savedConversation.ts';
import type { Answerer, ChatVariant, SavedConversation } from './savedConversation.ts';
import type { RunningAnswer } from './chatRun.ts';
import type { ChatTurn } from './useAiChat.ts';

// The states of a page that lost the AI it had: no wallet and no web account, or a wallet that does not connect the
// site. They forget the conversation only after the page was connected.
const LOST = new Set<ConnectionState['status']>(['noWallet', 'disconnected']);

// Who answers the page, or null when nothing does.
function answererOf(state: ConnectionState): Answerer | null {
  const answering = answeringState(state);
  return answering && {
    account: answering.account ?? null, signInId: answering.signInId ?? null, free: state.status !== 'connected',
  };
}

// What keeping a conversation reads from the hook and writes back into it.
export interface KeptChat {
  // The key the conversation is kept under, or null for a chat that keeps none, as the search bar.
  key: string | null;
  client: AiConnect;
  system: string;
  guards?: GuardPolicy;
  transcript: RefObject<ChatMessage[]>;
  // Where the messages of each turn begin in the transcript, turn by turn.
  turnStarts: RefObject<number[]>;
  // Whether the chat's tool source can resume a call that started without a result.
  resumes: boolean;
  activeGuard: RefObject<ChatGuard | null>;
  setGuard: Dispatch<SetStateAction<ChatGuard | null>>;
  setTurns: Dispatch<SetStateAction<ChatTurn[]>>;
  running: KeptRun;
}

// What the chat shows and runs: its turns as rendered and as written last, whether an answer runs, and the answer
// itself.
interface KeptRun {
  turns: ChatTurn[];
  busy: boolean;
  latestTurns: RefObject<ChatTurn[]>;
  answer: RefObject<RunningAnswer | null>;
}

// What answered the page during this visit, once it took back what it may: `free` for the free answers alone,
// `linked` once a wallet or an account connected it, which New chat turns to `free` on a page none connects any more.
type Answered = 'none' | 'free' | 'linked';

// What the page knows of its conversation: what answered it, whether this chat holds the conversation's key on the
// page, and the conversation's id, null until the chat draws or takes back one.
interface KeptProgress {
  answeredRef: RefObject<Answered>;
  ownsRef: RefObject<boolean>;
  conversationRef: RefObject<string | null>;
}

// The key the chat keeps its conversation under, read once as the chat starts, as its instructions are: a chat whose
// key changed would write one conversation under another's key. A null variant keeps none.
export function useConversationKey(variant: ChatVariant | null, system: string): string | null {
  const [key] = useState(() => (variant ? conversationKey({ variant, system }) : null));
  return key;
}

// Where each of `exchanges` begins in a transcript that holds them after its instructions.
function startsOf(exchanges: ChatMessage[][]): number[] {
  let start = 1;
  return exchanges.map((exchange) => {
    const begins = start;
    start += exchange.length;
    return begins;
  });
}

// Puts a kept conversation back, before any question this page already sent, under this page's instructions, each
// turn with its exchange, and goes on under its id. Its guard reads what the visitor wrote and what the tools
// returned, so the answers taken back draw their links.
function putBack(saved: SavedConversation, kept: KeptChat, conversationRef: RefObject<string | null>): void {
  conversationRef.current = saved.conversationId ?? conversationRef.current;
  const messages = saved.exchanges.flat();
  kept.transcript.current = [
    { role: 'system', content: kept.system }, ...messages, ...kept.transcript.current.slice(1),
  ];
  kept.turnStarts.current = [
    ...startsOf(saved.exchanges), ...kept.turnStarts.current.map((start) => start + messages.length),
  ];
  const guard = kept.activeGuard.current ?? createChatGuard(kept.guards);
  guard.remember(kept.transcript.current);
  kept.activeGuard.current = guard;
  kept.setGuard(guard);
  kept.setTurns((current) => [...saved.turns, ...current]);
}

// Keeps the conversation with the account that answers it and that account's sign in, from the turns as written last.
// A running answer's turn is kept as a stop would leave it. A page no AI answers keeps nothing, so a conversation
// forgotten as the visitor disconnected is not written back as the page goes. Neither do the free answers once an
// account connected the page: the turns it shows are that account's. Returns who it kept the conversation for, or null
// when it kept nothing.
function save(key: string, kept: KeptChat, answered: Answered, conversationId: string): Answerer | null {
  const answering = answererOf(kept.client.state);
  if (!answering || (answering.free && answered === 'linked')) {
    return null;
  }
  const open = readConversation(key)?.open ?? false;
  const turns = kept.running.latestTurns.current;
  const running = kept.running.answer.current;
  const asKept = running?.asKept;
  const shown = asKept && turns.length > 0 ? turns.with(-1, asKept(turns.at(-1)!)) : turns;
  const conversation = keptConversation({ turns: shown, busy: running !== null, transcript: kept.transcript.current,
    starts: kept.turnStarts.current });
  const { account, signInId, free } = answering;
  writeConversation(key,
    { ...conversation, open, account, ...(signInId && { signInId }), ...(free && { free }), conversationId });
  return answering;
}

// Whether the conversation on the page, last kept for the web sign in `keptFor`, belongs to a sign in the page lost:
// `state` shows no web account signed in, or another sign in. A state that does not tell the sign in, as while the
// wallet answers beside the account, leaves the conversation to the source that answers.
function signInLeft(keptFor: string | null | undefined, state: ConnectionState): boolean {
  const current = webSignInOf(state);
  return typeof keptFor === 'string' && current !== undefined && current !== keptFor;
}

// Whether the chat shows turns kept for a sign in the page lost, which it keeps no more.
function leftBehind(kept: KeptChat, keptFor: string | null | undefined): boolean {
  return kept.running.latestTurns.current.length > 0 && signInLeft(keptFor, kept.client.state);
}

// Takes back what an earlier page kept under `key`, when the account that answers this page may go on with it. A
// conversation of another account, or of another sign in, is forgotten, since its questions and its tools' results
// belong to that sign in. The free answers leave it instead, for its account to take back once it connects, and get
// null.
function takeBack(key: string, answering: Answerer, kept: KeptChat, conversationRef: RefObject<string | null>):
  boolean | null {
  const saved = readConversation(key, undefined, kept.resumes);
  if (!saved) {
    return false;
  }
  if (!belongsTo(saved, answering)) {
    if (answering.free) {
      return null;
    }
    forgetSaved(key);
    return false;
  }
  putBack(saved, kept, conversationRef);
  return true;
}

// Claims the key for this chat of the page, takes back what an earlier page kept the first time the page connects,
// and forgets it when a page that was connected loses its AI (`LOST`). A wallet that is locked or failed, a page that
// has not connected yet, and the end of the free answers keep it.
function useTakeBack(key: string | null, client: AiConnect, latest: RefObject<KeptChat>,
  { answeredRef, ownsRef, conversationRef }: KeptProgress) {
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const release = key ? claimConversation(key) : null;
    ownsRef.current = release !== null;
    if (!key || !release) {
      return undefined;
    }
    let live = true;
    const follow = (state: ConnectionState) => {
      const answering = answererOf(state);
      if (answering && answeredRef.current === 'none') {
        const taken = takeBack(key, answering, latest.current, conversationRef);
        if (taken !== null) {
          answeredRef.current = answering.free ? 'free' : 'linked';
          setRestored(taken);
        }
      } else if (state.status === 'connected') {
        answeredRef.current = 'linked';
      } else if (answeredRef.current === 'linked' && LOST.has(state.status)) {
        forgetSaved(key);
      }
    };
    void client.settledState().then((state) => live && follow(state));
    const unsubscribe = client.subscribe(follow);
    return () => {
      live = false;
      unsubscribe();
      release();
    };
  }, [client, key, latest, answeredRef, ownsRef, conversationRef]);
  return restored;
}

// Keeps the conversation each time an answer ends and as the page goes, once the page took back what an earlier page
// kept: the empty conversation a page opens with replaces nothing. Turns kept for a sign in the page lost are kept no
// more (`signInLeft`). Returns `keep`, which a running answer calls each time it writes into the conversation, so that
// write is kept at once, whether the page closes or the chat leaves it right after, and the ref of the sign in the
// conversation was kept for last, undefined before the chat kept any.
function useSaving(key: string | null, { turns, busy }: KeptRun, latest: RefObject<KeptChat>,
  { answeredRef, ownsRef, conversationRef }: KeptProgress) {
  const keptForRef = useRef<string | null | undefined>(undefined);
  const keep = useCallback(() => {
    if (!key || answeredRef.current === 'none' || !ownsRef.current || leftBehind(latest.current, keptForRef.current)) {
      return;
    }
    const answering = save(key, latest.current, answeredRef.current, conversationRef.current ??= newConversationId());
    if (answering) {
      keptForRef.current = answering.signInId;
    }
  }, [key, latest, answeredRef, ownsRef, conversationRef]);
  useEffect(() => {
    if (!busy) {
      keep();
    }
  }, [keep, turns, busy]);
  useEffect(() => {
    if (!key || typeof window === 'undefined') {
      return undefined;
    }
    window.addEventListener('pagehide', keep);
    return () => window.removeEventListener('pagehide', keep);
  }, [key, keep]);
  return { keep, keptForRef };
}

// Keeps the conversation at once (`keep`) for the source that goes on with it as the wallet starts answering beside
// the account, or as the visitor picks the account back. `keptForRef` holds the sign in it was kept for last. A
// conversation still kept for the sign in that answered before would be kept no more once the visitor signs out of
// that account beside the wallet (`signInLeft`).
function useKeptForSource(key: string | null, client: AiConnect, keep: () => void,
  keptForRef: RefObject<string | null | undefined>): void {
  useEffect(() => {
    if (!key) {
      return undefined;
    }
    return client.subscribe((state) => {
      if (state.status === 'connected' && state.otherSource && (state.signInId ?? null) !== keptForRef.current) {
        keep();
      }
    });
  }, [key, client, keep, keptForRef]);
}

// Keeps the conversation under the chat's key. Returns whether the page took a kept conversation back, for a module
// to open again where the visitor left it, `forget`, which New chat calls, `keep`, which keeps it at once, and
// `conversationId`, which gives the id the chat's runs pass to the tool source, or undefined for a chat that keeps no
// conversation, whose calls the source records no task for.
export function useKeptConversation(kept: KeptChat): {
  restored: boolean; forget: () => void; keep: () => void; conversationId: () => string | undefined;
} {
  const { key } = kept;
  const answeredRef = useRef<Answered>('none');
  const ownsRef = useRef(false);
  const latest = useRef(kept);
  const conversationRef = useRef<string | null>(null);
  useEffect(() => {
    latest.current = kept;
  });
  const progress = { answeredRef, ownsRef, conversationRef };
  const restored = useTakeBack(key, kept.client, latest, progress);
  const { keep, keptForRef } = useSaving(key, kept.running, latest, progress);
  useKeptForSource(key, kept.client, keep, keptForRef);
  const conversationId = useCallback(
    () => (key && ownsRef.current ? conversationRef.current ??= newConversationId() : undefined), [key]);
  const forget = useCallback(() => {
    // The new conversation is the free answers' own, unless an account answers the page now.
    if (answeredRef.current === 'linked' && latest.current.client.state.status !== 'connected') {
      answeredRef.current = 'free';
    }
    // It belongs to whoever answers it from now on, under an id of its own.
    keptForRef.current = undefined;
    if (key && ownsRef.current) {
      forgetSaved(key);
      if (conversationRef.current) {
        forgetConversationTasks(conversationRef.current);
      }
    }
    conversationRef.current = null;
  }, [key, keptForRef]);
  return { restored, forget, keep, conversationId };
}

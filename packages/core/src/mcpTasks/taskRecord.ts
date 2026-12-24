// The tasks an `McpToolSource` started, by the conversation and the id of the model's call, so a page that loads again
// finds the task of a call whose result never came (`resume`). A call id is unique within one conversation alone: the
// conversation's next answer, or another conversation of the tab, may use `call_0` again. So each entry holds the task
// id alone, under a key that names the conversation, the server and the call:
// `aiconnect:task:<conversation id>:<server address>:<call id>`, the conversation id written with
// `encodeURIComponent`. The record lives in the tab's sessionStorage, where the chat keeps its conversation, so it
// lasts as long as that conversation and no other site reads it. A page with no such storage, as a background worker
// or a server render, keeps it in memory for the page's life. A call with no conversation id gets no entry, since two
// conversations without one could share a source and an id (mcpToolSource.ts). An entry goes once its task ended, and
// `forgetConversationTasks` drops the entries of a conversation the chat forgot, as at New chat or at the end of the
// sign in that answered it.
//
// Version 0.1.26 kept its entries under `aiconnect:mcp-task:<server address>:<call id>`, with no conversation. The
// source reads none of them and drops those of its server as it starts (`TaskRecord`).

const KEY_PREFIX = 'aiconnect:task:';
const OLD_KEY_PREFIX = 'aiconnect:mcp-task:';

function attempt<T>(work: () => T): T | null {
  try {
    return work();
  } catch {
    return null;
  }
}

// The tab's storage, read from the page's window, or null where there is none or the browser blocks it.
function tabStorage(): Storage | null {
  return attempt(() => (globalThis as { window?: Window }).window?.sessionStorage ?? null);
}

// The keys of `storage` that start with `prefix`.
function keysFrom(storage: Storage, prefix: string): string[] {
  const keys = attempt(() => Array.from({ length: storage.length }, (_, index) => storage.key(index))) ?? [];
  return keys.filter((key): key is string => key?.startsWith(prefix) === true);
}

const conversationPrefix = (conversationId: string) => `${KEY_PREFIX}${encodeURIComponent(conversationId)}:`;

// Drops what the tab kept of the tasks of the conversation `conversationId`.
export function forgetConversationTasks(conversationId: string, storage: Storage | null = tabStorage()): void {
  if (storage) {
    for (const key of keysFrom(storage, conversationPrefix(conversationId))) {
      attempt(() => storage.removeItem(key));
    }
  }
}

// Where a call's task is recorded: the id of the model's call, and the conversation it belongs to.
export interface CallAddress {
  callId: string;
  conversationId: string;
}

export class TaskRecord {
  private readonly server: string;
  private readonly memory = new Map<string, string>();

  constructor(server: string) {
    this.server = server;
    const storage = tabStorage();
    if (storage) {
      for (const key of keysFrom(storage, `${OLD_KEY_PREFIX}${server}:`)) {
        attempt(() => storage.removeItem(key));
      }
    }
  }

  // The key of the call, in the tab's storage and in memory.
  private keyOf({ callId, conversationId }: CallAddress): string {
    return `${conversationPrefix(conversationId)}${this.server}:${callId}`;
  }

  get(call: CallAddress): string | null {
    const key = this.keyOf(call);
    return attempt(() => tabStorage()?.getItem(key) ?? null) ?? this.memory.get(key) ?? null;
  }

  set(call: CallAddress, taskId: string): void {
    const key = this.keyOf(call);
    this.memory.set(key, taskId);
    attempt(() => tabStorage()?.setItem(key, taskId));
  }

  delete(call: CallAddress): void {
    const key = this.keyOf(call);
    this.memory.delete(key);
    attempt(() => tabStorage()?.removeItem(key));
  }
}

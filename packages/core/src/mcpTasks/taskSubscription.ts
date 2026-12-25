// One `subscriptions/listen` stream that follows a task of the 2026-07-28 extension (modernTasks.ts), and the time the
// client gives the task to live. The server acknowledges the subscription with the task ids it agreed to follow, then
// pushes each state of those tasks as `notifications/tasks`. Once it acknowledged the task, the client reads the task
// once with `tasks/get`, since a state sent before the acknowledgement reached no stream, and that read is let to end
// even when the stream ends first.

import { DEFAULT_REQUEST_TIMEOUT_MSEC, SUBSCRIPTION_ID_META_KEY } from '@modelcontextprotocol/client';
import type { JSONRPCNotification } from '@modelcontextprotocol/client';
import { eitherSignal } from '../eitherSignal.ts';
import { neverAnswered } from '../neverAnswered.ts';
import type { TaskChannel } from './taskChannel.ts';
import { readTask, taskEnd } from './taskShapes.ts';
import type { TaskEnd, TaskState } from './taskShapes.ts';

// How long the server has to acknowledge a subscription, the time the MCP client gives a `subscriptions/listen`
// acknowledgement. A fetch that reads each answer whole, as AI Wallet's page bridge does, never shows it in time.
const ACKNOWLEDGEMENT_WAIT_MS = DEFAULT_REQUEST_TIMEOUT_MSEC;

const ACKNOWLEDGED = 'notifications/subscriptions/acknowledged';

// How a subscription ended: with the task's end; its stream dropped after the server acknowledged the task; one of its
// requests did not reach the server; the server refused it or acknowledged nothing in time; the server left the task
// out of its acknowledgement, as a server that pushes no state does; or it no longer knows the task.
export type Watched = TaskEnd | 'dropped' | 'unreached' | 'refused' | 'unfollowed' | 'unknown';

type Params = { _meta?: Record<string, unknown>; notifications?: { taskIds?: unknown } } | undefined;

function subscriptionOf(notification: JSONRPCNotification): unknown {
  return (notification.params as Params)?._meta?.[SUBSCRIPTION_ID_META_KEY];
}

// The time the server keeps the task, counted from when the client first received the task, by the client's own
// clock, so a server whose clock differs moves no deadline. Each state the client receives gives the time to live
// again, which the server may change while the task works. `expired` resolves once that time passed, or never for a
// task the server keeps as long as it likes.
export class TaskLifetime {
  readonly expired: Promise<'expired'>;
  private readonly received = Date.now();
  private ttlMs: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private expire: (expired: 'expired') => void = () => {};

  constructor(task: TaskState, signal: AbortSignal) {
    this.expired = new Promise((resolve) => {
      this.expire = resolve;
    });
    signal.addEventListener('abort', () => clearTimeout(this.timer), { once: true });
    this.refresh(task);
  }

  refresh({ ttlMs }: TaskState): void {
    if (ttlMs === this.ttlMs) {
      return;
    }
    this.ttlMs = ttlMs;
    clearTimeout(this.timer);
    if (ttlMs !== null) {
      this.timer = setTimeout(() => this.expire('expired'), Math.max(0, this.received + ttlMs - Date.now()));
    }
  }
}

export class TaskSubscription {
  private readonly channel: TaskChannel;
  private readonly taskId: string;
  private readonly lifetime: TaskLifetime;
  private readonly id: string;
  private acknowledged = false;
  private open = true;
  private reading: Promise<void> = Promise.resolve();
  private acknowledgement: ReturnType<typeof setTimeout> | undefined;
  private settle: (watched: Watched) => void = () => {};

  constructor(channel: TaskChannel, taskId: string, lifetime: TaskLifetime) {
    this.channel = channel;
    this.taskId = taskId;
    this.lifetime = lifetime;
    this.id = channel.newId();
  }

  // Opens the subscription and gives how it ended. Aborting `signal` closes it and rejects with the signal's reason.
  async watch(signal: AbortSignal): Promise<Watched> {
    const closing = new AbortController();
    let stopped: () => void = () => {};
    const watched = new Promise<Watched>((resolve, reject) => {
      this.settle = resolve;
      stopped = () => reject(signal.reason);
    });
    signal.addEventListener('abort', stopped, { once: true });
    this.acknowledgement = setTimeout(() => this.settle('refused'), ACKNOWLEDGEMENT_WAIT_MS);
    this.channel.request('subscriptions/listen', { notifications: { taskIds: [this.taskId] } }, {
      id: this.id, signal: eitherSignal(signal, closing.signal),
      onNotification: (notification) => this.heard(notification, signal), onStreamEnd: () => this.ended(),
    }).then(() => this.ended(), (error: unknown) => {
      if (!closing.signal.aborted && !signal.aborted) {
        this.failed(error);
      }
    });
    try {
      return await watched;
    } finally {
      clearTimeout(this.acknowledgement);
      signal.removeEventListener('abort', stopped);
      closing.abort();
      if (this.open) {
        this.channel.notify('notifications/cancelled', { requestId: this.id }).catch(() => {});
      }
    }
  }

  // A notification of this subscription: its acknowledgement, which names the task when the server follows it, or a
  // state of the task.
  private heard(notification: JSONRPCNotification, signal: AbortSignal): void {
    const subscription = subscriptionOf(notification);
    const ours = subscription === undefined || subscription === this.id;
    if (notification.method === ACKNOWLEDGED && subscription === this.id && !this.acknowledged) {
      this.acknowledged = true;
      clearTimeout(this.acknowledgement);
      const named = (notification.params as Params)?.notifications?.taskIds;
      if (!Array.isArray(named) || !named.includes(this.taskId)) {
        this.settle('unfollowed');
        return;
      }
      this.reading = this.read(signal);
    } else if (notification.method === 'notifications/tasks' && ours) {
      this.received(readTask(notification.params));
    }
  }

  // The one `tasks/get` of an acknowledged subscription. A task the server no longer knows ends the wait, and a read
  // that did not reach the server is left to the next subscription.
  private async read(signal: AbortSignal): Promise<void> {
    try {
      this.received(readTask(await this.channel.request('tasks/get', { taskId: this.taskId }, { signal })));
    } catch (error) {
      if (!signal.aborted) {
        this.settle(neverAnswered(error) ? 'unreached' : 'unknown');
      }
    }
  }

  private received(task: TaskState | null): void {
    if (task?.taskId !== this.taskId) {
      return;
    }
    this.lifetime.refresh(task);
    const end = taskEnd(task);
    if (end) {
      this.settle(end);
    }
  }

  // The subscription's request failed: it did not reach the server, or the server refused it.
  private failed(error: unknown): void {
    if (neverAnswered(error)) {
      this.open = false;
      this.settle('unreached');
      return;
    }
    this.ended();
  }

  // The stream ended. Before an acknowledgement it was refused; after one, the read it started ends first.
  private ended(): void {
    this.open = false;
    if (!this.acknowledged) {
      this.settle('refused');
      return;
    }
    void this.reading.then(() => this.settle('dropped'));
  }
}

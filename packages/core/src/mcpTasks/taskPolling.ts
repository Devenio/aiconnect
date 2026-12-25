// The task of a 2026-07-28 server that pushes no state of it (modernTasks.ts), as FastMCP's: the Tasks extension lets a
// server push `notifications/tasks` and has every server answer `tasks/get`. The client reads the task at once, since
// it may have ended, then at the interval the server gives with each state, until the task ends. A read that does not
// reach the server, or that it leaves unanswered for 60 seconds, is tried again at the same interval, six times in a
// row at most. A task the server no longer knows leaves the outcome unknown.

import { DEFAULT_REQUEST_TIMEOUT_MSEC } from '@modelcontextprotocol/client';
import { eitherSignal } from '../eitherSignal.ts';
import { neverAnswered } from '../neverAnswered.ts';
import type { TaskChannel } from './taskChannel.ts';
import { readTask, taskEnd } from './taskShapes.ts';
import type { CallOutcome, TaskState } from './taskShapes.ts';
import type { TaskLifetime } from './taskSubscription.ts';

// The interval of a server that gives none, the one of the extension's own examples, and the bounds of one it gives:
// a server that says 0 is not asked in a loop, and a timer takes 24.8 days at most.
const DEFAULT_INTERVAL_MS = 5_000;
const SHORTEST_INTERVAL_MS = 250;
const LONGEST_INTERVAL_MS = 2_147_483_647;

const MISSED_READS = 6;

// Resolves after `ms`, or rejects as soon as `signal` aborts.
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

function intervalOf({ pollIntervalMs = DEFAULT_INTERVAL_MS }: TaskState): number {
  return Math.min(LONGEST_INTERVAL_MS, Math.max(SHORTEST_INTERVAL_MS, pollIntervalMs));
}

// The task as the server holds it now, 'missed' when the server gave no answer, or null when it knows no such task.
async function readState(channel: TaskChannel, taskId: string,
  signal: AbortSignal): Promise<TaskState | 'missed' | null> {
  const silence = new AbortController();
  const timer = setTimeout(() => silence.abort(), DEFAULT_REQUEST_TIMEOUT_MSEC);
  try {
    const answer = await channel.request('tasks/get', { taskId }, { signal: eitherSignal(signal, silence.signal) });
    const task = readTask(answer);
    return task?.taskId === taskId ? task : null;
  } catch (error) {
    signal.throwIfAborted();
    return silence.signal.aborted || neverAnswered(error) ? 'missed' : null;
  } finally {
    clearTimeout(timer);
  }
}

// Reads the task until it ends, or gives null when its outcome is unknown. Aborting `signal` rejects with its reason.
export async function pollTask(channel: TaskChannel, task: TaskState, lifetime: TaskLifetime,
  signal: AbortSignal): Promise<CallOutcome> {
  let interval = intervalOf(task);
  let missed = 0;
  for (;;) {
    const state = await readState(channel, task.taskId, signal);
    if (state === null || (state === 'missed' && missed >= MISSED_READS)) {
      return null;
    }
    missed = state === 'missed' ? missed + 1 : 0;
    if (state !== 'missed') {
      lifetime.refresh(state);
      const end = taskEnd(state);
      if (end) {
        return end;
      }
      interval = intervalOf(state);
    }
    await pause(interval, signal);
  }
}

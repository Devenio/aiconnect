// A tool call to a server of the 2026-07-28 revision that offers the tasks extension (taskShapes.ts), on the task
// channel (taskChannel.ts). The call names the extension among its capabilities, so the server may answer with the
// result or with a task. The client follows a task through a `subscriptions/listen` stream for its id, on which the
// server pushes each state of the task as a `notifications/tasks` carrying the whole task, its result once it
// completed (taskSubscription.ts). The client sends one `tasks/get` each time the server acknowledges a subscription,
// since a state sent before that acknowledgement reached no stream. A stream that ends while the task works opens
// again after a delay that doubles, a few times at most, and a stream that stayed open a while counts as a healthy
// one. A request that does not reach the server, as while the network is down or the server restarts, is tried again
// within the same attempts. A server that leaves the task out of its acknowledgement pushes no state of it, so the
// client asks for the task with `tasks/get` at the server's own interval until the task ends (taskPolling.ts). The
// outcome is unknown, and the model reads the interrupted result, when the client cannot follow the task: the server
// refuses the subscription, acknowledges nothing within 60 seconds (a fetch that reads each answer whole never sees
// the acknowledgement), forgets the task, ends its streams too often, or keeps the task past its time to live,
// measured from when the client received each state. The visitor's Stop sends `tasks/cancel`, as the extension asks in
// place of `notifications/cancelled`, and so does a task that asks for input. A chat that leaves the page stops
// waiting and leaves the task to run.

import { DEFAULT_REQUEST_TIMEOUT_MSEC } from '@modelcontextprotocol/client';
import type { JSONRPCNotification } from '@modelcontextprotocol/client';
import { eitherSignal } from '../eitherSignal.ts';
import { answerLost } from '../neverAnswered.ts';
import type { TaskChannel } from './taskChannel.ts';
import { pause, pollTask } from './taskPolling.ts';
import { TaskLifetime, TaskSubscription } from './taskSubscription.ts';
import { createdTask, isCallToolResult, stoppedByVisitor, taskEnd } from './taskShapes.ts';
import type { CallOutcome, TaskState, ToolCallParams } from './taskShapes.ts';

// The delays before each new subscription after a stream ended, doubling, as many as the attempts the client makes.
const RECONNECT_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000, 8_000];

// A stream that stayed open this long was healthy: the next drop starts the delays again.
const HEALTHY_STREAM_MS = 30_000;

// Follows the task to its end, or null when the client cannot follow it.
async function followTask(channel: TaskChannel, task: TaskState, signal: AbortSignal): Promise<CallOutcome> {
  const following = new AbortController();
  const watched = eitherSignal(signal, following.signal);
  const lifetime = new TaskLifetime(task, following.signal);
  let attempts = 0;
  try {
    for (;;) {
      const opened = Date.now();
      const subscription = new TaskSubscription(channel, task.taskId, lifetime);
      const outcome = await Promise.race([subscription.watch(watched), lifetime.expired]);
      if (typeof outcome === 'object') {
        return outcome;
      }
      if (outcome === 'unfollowed') {
        return await Promise.race([pollTask(channel, task, lifetime, watched), lifetime.expired.then(() => null)]);
      }
      if (outcome !== 'dropped' && outcome !== 'unreached') {
        return null;
      }
      attempts = outcome === 'dropped' && Date.now() - opened >= HEALTHY_STREAM_MS ? 0 : attempts;
      if (attempts >= RECONNECT_DELAYS_MS.length) {
        return null;
      }
      await Promise.race([pause(RECONNECT_DELAYS_MS[attempts], watched), lifetime.expired]);
      attempts += 1;
    }
  } catch {
    signal.throwIfAborted();
    return null;
  } finally {
    following.abort();
  }
}

// Asks the server to cancel the task. The answer changes nothing for the page, which no longer waits.
function cancelTask(channel: TaskChannel, taskId: string): void {
  channel.request('tasks/cancel', { taskId }).catch(() => {});
}

// Waits for the end of a task the server holds: one this call started, or one an earlier page started. A task waiting
// for input the chat cannot give is cancelled, and so is a task the visitor stopped.
export async function awaitTask(channel: TaskChannel, task: TaskState,
  signal: AbortSignal | undefined): Promise<CallOutcome> {
  try {
    const end = taskEnd(task) ?? await followTask(channel, task, signal ?? new AbortController().signal);
    if (end && 'open' in end && end.open) {
      cancelTask(channel, task.taskId);
    }
    return end;
  } catch (error) {
    if (stoppedByVisitor(signal)) {
      cancelTask(channel, task.taskId);
    }
    throw error;
  }
}

// The `tools/call` request with a progress token of its own. Each progress notification restarts the client's 60
// seconds, as for any call (mcpToolSource.ts), until the server answers with the result or a task. A call silent for 60
// seconds is cancelled by closing its stream, as the revision asks, and gives null, and so does a call whose answer was
// lost.
async function sendCall(channel: TaskChannel, params: ToolCallParams,
  signal: AbortSignal | undefined): Promise<Record<string, unknown> | null> {
  const token = channel.newId();
  const silence = new AbortController();
  let timer = setTimeout(() => silence.abort(), DEFAULT_REQUEST_TIMEOUT_MSEC);
  const heard = (notification: JSONRPCNotification) => {
    const sent = (notification.params as { progressToken?: unknown } | undefined)?.progressToken;
    if (notification.method === 'notifications/progress' && sent === token) {
      clearTimeout(timer);
      timer = setTimeout(() => silence.abort(), DEFAULT_REQUEST_TIMEOUT_MSEC);
    }
  };
  const meta = { ...params._meta, progressToken: token };
  const stopped = eitherSignal(signal, silence.signal);
  try {
    return await channel.request('tools/call', { ...params, _meta: meta }, { signal: stopped, onNotification: heard });
  } catch (error) {
    if (!signal?.aborted && (silence.signal.aborted || answerLost(error))) {
      return null;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export interface ModernCall {
  params: ToolCallParams;
  signal?: AbortSignal;
  onTask?: (taskId: string) => void;
}

// Runs the call. A task the server answers with is reported through `onTask` and followed to its end.
export async function callOnChannel(channel: TaskChannel, { params, signal, onTask }: ModernCall):
  Promise<CallOutcome> {
  const answer = await sendCall(channel, params, signal);
  const task = answer && createdTask(answer);
  if (!task) {
    return answer && isCallToolResult(answer) ? { result: answer } : null;
  }
  onTask?.(task.taskId);
  return awaitTask(channel, task, signal);
}

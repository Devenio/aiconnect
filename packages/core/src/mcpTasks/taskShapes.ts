// The tasks of MCP as a tool call meets them, read from what the server sends. A server may answer a tool call with a
// task it keeps in place of the call's result, and give that result once the task ends. The 2026-07-28 revision
// defines tasks in its extension `io.modelcontextprotocol/tasks`: the answer carries `resultType: "task"` with the
// task's fields, and every later state of the task, from `tasks/get` or a `notifications/tasks`, is the whole task with
// its result or its error once it ended. The 2025-11-25 revision wraps the task in `task` and gives the result through
// `tasks/result`. These functions read either shape and say what the model reads once a task ended.

import type { CallToolResult } from '@modelcontextprotocol/client';

// The extension of the 2026-07-28 revision, which the client names in a request's capabilities and the server in its
// own.
export const TASKS_EXTENSION = 'io.modelcontextprotocol/tasks';

// The params of a `tools/call` request.
export interface ToolCallParams {
  name: string;
  arguments: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export type TaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';

// A task as the client follows it: its id, its status, the result of a completed task or the words of one that did not
// complete, how long the server keeps it after its creation, null for as long as it likes, and the interval at which
// the server wants to be asked for it, when it gives one.
export interface TaskState {
  taskId: string;
  status: TaskStatus;
  ttlMs: number | null;
  pollIntervalMs?: number;
  result?: CallToolResult;
  error?: string;
}

// How a task ended for the chat: the tool's result, or the words of a task that failed, was cancelled or asked for
// input the chat cannot give. Such a task still runs on the server (`open`), which the client then asks to cancel it.
export type TaskEnd = { result: CallToolResult } | { error: string; open?: boolean };

// What a call gives: the tool's result or its task's end, or null when the outcome is unknown, as for a call silent
// for 60 seconds or a task the client lost.
export type CallOutcome = TaskEnd | null;

// Whether the visitor's Stop aborted `signal`: its reason is the `AbortError` an `AbortController` gives by default. A
// signal aborted for another reason, as a chat that leaves the page gives, stops the waiting and leaves the task to
// run, for the page that shows the chat next to wait for it.
export function stoppedByVisitor(signal: AbortSignal | undefined): boolean {
  const reason: unknown = signal?.reason;
  return signal?.aborted === true && reason instanceof DOMException && reason.name === 'AbortError';
}

const STATUSES = new Set<unknown>(['working', 'input_required', 'completed', 'failed', 'cancelled']);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
  && !Array.isArray(value);

// The words of a failed task's JSON-RPC error, or of its status message when the error has none.
function failureWords(task: Record<string, unknown>): string {
  const error = isRecord(task.error) ? task.error : {};
  const message = typeof error.message === 'string' ? error.message : task.statusMessage;
  return typeof message === 'string' && message ? message : 'the task failed';
}

export function isCallToolResult(value: unknown): value is CallToolResult {
  return isRecord(value) && Array.isArray(value.content);
}

// A task of either revision, or null for anything else: `ttlMs` in 2026-07-28, `ttl` in 2025-11-25.
export function readTask(value: unknown): TaskState | null {
  if (!isRecord(value) || typeof value.taskId !== 'string' || !STATUSES.has(value.status)) {
    return null;
  }
  const ttl = value.ttlMs ?? value.ttl;
  const state: TaskState = {
    taskId: value.taskId,
    status: value.status as TaskStatus,
    ttlMs: typeof ttl === 'number' ? ttl : null,
  };
  if (typeof value.pollIntervalMs === 'number') {
    state.pollIntervalMs = value.pollIntervalMs;
  }
  if (state.status === 'completed' && isCallToolResult(value.result)) {
    state.result = value.result;
  }
  if (state.status === 'failed') {
    state.error = failureWords(value);
  }
  return state;
}

// The task a 2026-07-28 server answered a tool call with, or null for a result of its own.
export function createdTask(result: Record<string, unknown>): TaskState | null {
  return result.resultType === 'task' ? readTask(result) : null;
}

// The task a 2025-11-25 server answered a tool call with, in its `task` field, or null for a result of its own.
export function createdLegacyTask(result: Record<string, unknown>): TaskState | null {
  return readTask(result.task);
}

// How a task of the 2026-07-28 revision ended, or null while it works. Such a task carries its result once it
// completed; one of 2025-11-25 gives it through `tasks/result` instead.
export function taskEnd(task: TaskState): TaskEnd | null {
  switch (task.status) {
    case 'working':
      return null;
    case 'completed':
      return task.result ? { result: task.result } : { error: 'the task completed with no result' };
    case 'cancelled':
      return { error: 'the task was cancelled' };
    case 'input_required':
      return { error: 'the task asked for input the chat cannot give', open: true };
    default:
      return { error: task.error ?? 'the task failed' };
  }
}

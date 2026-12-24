// The tool calls of a turn as they run: a cyan light while the site's tool works, a check once its
// result is back, and the arguments the visitor's AI chose, so the visitor sees what was searched. A tool
// still working when the answer ended gets a grey light that holds still: since Stop ends the answer without
// waiting for the tool, its result never comes. So does a call that reads as interrupted, whose answer was lost: an
// order that may have gone through never says it failed. The tools the site keeps out of `visibleTools` run without a
// line.
// In a chat with `approval`, a call that waits for the visitor, was declined, expired or was blocked shows its
// approval card in place of its line (ApprovalCard.tsx), whatever `visibleTools` says. A call the visitor approved says
// so on its line, and says in its place that its outcome is unknown once its result can no longer come, so the visitor
// checks before asking for the same action again.

import { isToolError } from '@tensorpass/aiconnect';
import type { ToolActivity as Activity } from '../../useAiChat.ts';
import { INTERRUPTED_RESULT } from '../../interruptedCalls.ts';
import { useModuleCopy } from '../../ModuleCopyContext.ts';
import type { ModuleMessages } from '../../moduleMessages.ts';
import { ApprovalCard } from './ApprovalCard.tsx';
import type { ApprovalDetails } from './ApprovalCard.tsx';
import { CheckIcon } from './icons.tsx';

type ToolStatus = 'running' | 'stopped' | 'done' | 'failed';

const SUMMARY_LENGTH = 60;

function statusOf({ result }: Activity, live: boolean): ToolStatus {
  if (result === null) {
    return live ? 'running' : 'stopped';
  }
  if (result === INTERRUPTED_RESULT) {
    return 'stopped';
  }
  return isToolError(result) ? 'failed' : 'done';
}

function argumentSummary(args: Record<string, unknown>): string {
  const summary = Object.entries(args)
    .filter(([, value]) => value !== undefined && value !== null && value !== '')
    .map(([name, value]) => `${name} ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(', ');
  // Cut by characters, as the address labels of the answer are, so an emoji or a rare CJK character at the cut is
  // not split into half of a surrogate pair, which the row would draw as a replacement character. A character takes
  // one or two UTF-16 units, so this start of a long argument always holds enough of them to find the cut.
  const characters = [...summary.slice(0, 2 * SUMMARY_LENGTH + 1)];
  return characters.length > SUMMARY_LENGTH ? `${characters.slice(0, SUMMARY_LENGTH - 1).join('')}…` : summary;
}

const STATUS_WORD = { running: 'toolRunning', stopped: 'toolStopped', done: 'toolDone' } as const;

function ToolRow({ activity, label, live }: { activity: Activity; label?: string; live: boolean }) {
  const { moduleMessages } = useModuleCopy();
  const status = statusOf(activity, live);
  const summary = argumentSummary(activity.call.arguments);
  const approved = activity.approval?.status === 'approved';
  const unknown = approved && status === 'stopped';
  return (
    <li className="aic-tool" data-status={status}>
      <span className="aic-tool-light" aria-hidden="true">{status === 'done' ? <CheckIcon /> : null}</span>
      {label ? <span className="aic-tool-label">{label}</span> : (
        <code className="aic-tool-name">{activity.call.name}</code>
      )}
      {summary ? <span className="aic-tool-args">{summary}</span> : null}
      {approved ? (
        <span className="aic-tool-approved">
          {unknown ? moduleMessages.toolStopped : moduleMessages.approvalApproved}
        </span>
      ) : null}
      {status === 'failed' ? <span className="aic-tool-failed">{moduleMessages.toolFailed}</span> : null}
      {status === 'failed' || unknown ? null : (
        <span className="aic-visually-hidden">{moduleMessages[STATUS_WORD[status]]}</span>
      )}
    </li>
  );
}

export interface ToolActivityListProps {
  tools: Activity[];
  // A plain name for each tool, shown in place of the tool's own name.
  labels?: Record<string, string>;
  // Whether the answer of this turn is still coming.
  live?: boolean;
  // What a call that waits for the visitor will do, drawn by the site. The card shows the call's arguments without it.
  approvalDetails?: ApprovalDetails;
}

// Whether the call shows its approval card in place of its line.
const showsCard = ({ approval }: Activity): boolean => Boolean(approval && approval.status !== 'approved');

// The action's name on its card: the site's label, the tool's title, or its name when the site shows the tool.
export function approvalLabel(activity: Activity, copy: ModuleMessages, labels?: Record<string, string>): string {
  const { name } = activity.call;
  return labels?.[name] ?? activity.approval?.title ?? (activity.visible === false ? copy.approvalAction : name);
}

function ApprovalItem({ activity, labels, live, approvalDetails }: Omit<ToolActivityListProps, 'tools'> & {
  activity: Activity;
}) {
  const { moduleMessages } = useModuleCopy();
  return (
    <li className="aic-approval-item">
      <ApprovalCard activity={activity} label={approvalLabel(activity, moduleMessages, labels)} live={live ?? true}
        details={approvalDetails?.(activity.call)} />
    </li>
  );
}

export function ToolActivityList({ tools, labels, live = true, approvalDetails }: ToolActivityListProps) {
  const shown = tools.filter((activity) => activity.visible !== false || showsCard(activity));
  if (shown.length === 0) {
    return null;
  }
  return (
    <ul className="aic-tools" tabIndex={-1}>
      {shown.map((activity, index) => (showsCard(activity) ? (
        <ApprovalItem key={`${index}:${activity.call.id}`} activity={activity} labels={labels} live={live}
          approvalDetails={approvalDetails} />
      ) : (
        <ToolRow key={`${index}:${activity.call.id}`} activity={activity} label={labels?.[activity.call.name]}
          live={live} />
      )))}
    </ul>
  );
}

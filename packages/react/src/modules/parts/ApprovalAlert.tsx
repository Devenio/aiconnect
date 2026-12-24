// The alert that tells a screen reader a call waits for the visitor. The card itself appears in a region that is busy
// while the answer comes, and a screen reader holds back what a busy region gains, so a module draws this alert beside
// that region. It is assertive because the card expires, and because VoiceOver did not say the card when its own
// region, which is polite, stopped being busy instead. It stays on the page, empty, so that its words are a change to
// say, and it has no role `alert`, which an empty one would show to a page that looks for its errors.

import { useModuleCopy } from '../../ModuleCopyContext.ts';
import type { ToolActivity } from '../../useAiChat.ts';
import { approvalLabel } from './ToolActivity.tsx';
import type { ModuleChat } from './useModuleChat.ts';

export interface ApprovalAlertProps {
  chat: Pick<ModuleChat, 'busy' | 'turns'>;
  // A plain name for each tool, as the card shows it.
  labels?: Record<string, string>;
}

export function ApprovalAlert({ chat, labels }: ApprovalAlertProps) {
  const { moduleMessages: copy } = useModuleCopy();
  const tools = chat.busy ? chat.turns.at(-1)?.tools ?? [] : [];
  const index = tools.findIndex(({ approval, decide }) => approval?.status === 'pending' && decide);
  const waiting: ToolActivity | undefined = tools[index];
  const title = waiting?.approval?.step === 'verify' ? copy.verifyTitle : copy.approvalTitle;
  return (
    <div className="aic-visually-hidden" aria-live="assertive" aria-atomic="true">
      {/* The key makes a second call with the same words a new text, which is said again. */}
      {waiting ? <span key={index}>{title} {approvalLabel(waiting, copy, labels)}</span> : null}
    </div>
  );
}

// The card of a call that needs the visitor, for a chat with `approval`. While the call waits, the card names the
// action, shows what it will do (the site's own `approvalDetails`, or each argument the call sends as a labelled field)
// and offers Approve, Decline and, unless a rule of the site asks for this tool, "Always approve in this chat". A call
// the Auto classifier blocked shows the classifier's reason and "Allow anyway", which runs it once after the answer
// ended. A declined call, a card left past its delay and a card the answer's Stop left open keep a line that says so.
// A call a `verify` rule holds back shows the factor's step in place of Approve: a passkey's button, or a field for the
// code. A call handed to a second person shows whom it waits for, with the visitor's withdrawal, until that person
// decides, and then the outcome. A card's buttons take a click once they were shown for half a second, and the second
// click of a double click answers nothing, so a click meant for one card never answers the next. Answering moves the
// focus to the turn's list of tools, since the buttons leave with the answer.

import { useEffect, useId, useState } from 'react';
import type { FormEvent, MouseEvent, ReactNode } from 'react';
import type { ApprovalAnswer, ToolCall } from '@tensorpass/aiconnect';
import type { ToolActivity } from '../../useAiChat.ts';
import { useModuleCopy } from '../../ModuleCopyContext.ts';

// What a call will do, drawn by the site from its own data, such as the book and the price of an order.
export type ApprovalDetails = (call: ToolCall) => ReactNode;

// A text that is empty or holds only spaces reads in quotes, and null reads null, since Approve sends them as the call
// holds them.
const fieldText = (value: unknown): string => (
  typeof value === 'string' && value.trim() !== '' ? value : JSON.stringify(value));

// Each argument the call sends. An undefined value is left out, since the call's JSON drops it.
function ArgumentFields({ args }: { args: Record<string, unknown> }) {
  const fields = Object.entries(args).filter(([, value]) => value !== undefined);
  if (fields.length === 0) {
    return null;
  }
  return (
    <dl className="aic-approval-fields">
      {fields.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{fieldText(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

// How long a card's buttons stay disabled once they are shown. When the model asks for several calls at once, the next
// card comes in under the pointer about 10 ms after the visitor answered the one before, and the second tap of a double
// tap reaches it as a click of detail 1 in WebKit and Firefox. A disabled button takes no click, and a site's browser
// tests wait until it is enabled.
const ANSWER_DELAY_MS = 500;

interface AnswerButtonProps {
  act: () => void;
  primary?: boolean;
  quiet?: boolean;
  children: ReactNode;
}

// A button that answers its card. The second click of a double click answers nothing, since the first one answered
// the card it was meant for, while Enter and Space on the focused button give a click of detail 0. Answering moves the
// focus to the turn's tools, which hold the call's settled line once the buttons are gone.
function AnswerButton({ act, primary, quiet, children }: AnswerButtonProps) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), ANSWER_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  const answer = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.detail > 1) {
      return;
    }
    const list = event.currentTarget.closest<HTMLElement>('.aic-tools');
    act();
    list?.focus();
  };
  return (
    <button type="button" className="aic-approval-button" data-primary={primary ? '' : undefined}
      data-quiet={quiet ? '' : undefined} disabled={!shown} onClick={answer}>{children}</button>
  );
}

interface CardProps {
  activity: ToolActivity;
  // The action's name as the visitor reads it.
  label: string;
  // Whether the answer of the turn is still coming.
  live: boolean;
  details?: ReactNode;
}

function CardButtons({ activity }: { activity: ToolActivity }) {
  const { moduleMessages: copy } = useModuleCopy();
  const answer = (value: ApprovalAnswer) => () => activity.decide?.(value);
  return (
    <div className="aic-approval-actions">
      <AnswerButton act={answer('approve')} primary>{copy.approve}</AnswerButton>
      <AnswerButton act={answer('decline')}>{copy.decline}</AnswerButton>
      {activity.approval?.offersKind ? (
        <AnswerButton act={answer('approveKind')} quiet>{copy.approveKind}</AnswerButton>
      ) : null}
    </div>
  );
}

// The factor's step: the passkey's button, or the code's field, beside Decline.
function FactorStep({ activity }: { activity: ToolActivity }) {
  const { moduleMessages: copy } = useModuleCopy();
  const [code, setCode] = useState('');
  const codeId = useId();
  const decline = () => activity.decide?.('decline');
  if (activity.approval?.factor === 'passkey') {
    return (
      <div className="aic-approval-actions">
        <AnswerButton act={() => activity.decide?.('verify')} primary>{copy.verifyPasskey}</AnswerButton>
        <AnswerButton act={decline}>{copy.decline}</AnswerButton>
      </div>
    );
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const list = event.currentTarget.closest<HTMLElement>('.aic-tools');
    activity.decide?.({ code: code.trim() });
    list?.focus();
  };
  return (
    <form className="aic-approval-actions" onSubmit={submit}>
      <label className="aic-visually-hidden" htmlFor={codeId}>{copy.verifyCodeLabel}</label>
      <input id={codeId} className="aic-approval-code" type="text" inputMode="numeric" autoComplete="one-time-code"
        dir="ltr" required placeholder={copy.verifyCodeLabel} value={code}
        onChange={(event) => setCode(event.target.value)} />
      <button type="submit" className="aic-approval-button" data-primary="">{copy.verifyCode}</button>
      <AnswerButton act={decline}>{copy.decline}</AnswerButton>
    </form>
  );
}

// What the card offers while it waits: the factor's step or the buttons, the line while the site checks the factor,
// or the line of a card the answer no longer waits for.
function PendingActions({ activity, live }: Pick<CardProps, 'activity' | 'live'>) {
  const { moduleMessages: copy } = useModuleCopy();
  if (activity.approval?.checking) {
    return <p className="aic-approval-status" role="status">{copy.verifyChecking}</p>;
  }
  if (!live || !activity.decide) {
    return <p className="aic-approval-status">{copy.approvalUnanswered}</p>;
  }
  const verify = activity.approval?.step === 'verify';
  return verify ? <FactorStep activity={activity} /> : <CardButtons activity={activity} />;
}

function PendingCard({ activity, label, live, details }: CardProps) {
  const { moduleMessages: copy } = useModuleCopy();
  const titleId = useId();
  const verify = activity.approval?.step === 'verify';
  return (
    <div className="aic-approval" role="group" aria-labelledby={titleId} data-state="pending"
      data-step={verify ? 'verify' : undefined}>
      <p className="aic-approval-title" id={titleId}>
        {verify ? copy.verifyTitle : copy.approvalTitle} <span className="aic-approval-action">{label}</span>
      </p>
      {activity.approval?.fellBack ? <p className="aic-approval-note">{copy.approvalFellBack}</p> : null}
      {activity.approval?.readOnlyClaim ? <p className="aic-approval-note">{copy.approvalReadOnlyClaim}</p> : null}
      {details ?? <ArgumentFields args={activity.call.arguments} />}
      <PendingActions activity={activity} live={live} />
    </div>
  );
}

// The card of a call handed to a second person: whom it waits for and the visitor's withdrawal, then the outcome,
// with the result of a call the second person approved.
function CosignCard({ activity, label, details }: CardProps) {
  const { moduleMessages: copy } = useModuleCopy();
  const titleId = useId();
  const { approval, withdraw } = activity;
  const name = approval?.ticket?.approver ?? '';
  const words: Record<string, string> = {
    cosigning: copy.cosignWaiting, cosigned: copy.cosignApproved, refused: copy.cosignRefused,
    withdrawn: copy.cosignWithdrawn, expired: copy.approvalExpired,
  };
  const status = approval?.status ?? 'cosigning';
  return (
    <div className="aic-approval" role="group" aria-labelledby={titleId} data-state={status}>
      <p className="aic-approval-title" id={titleId}><span className="aic-approval-action">{label}</span></p>
      {status === 'cosigning' ? details ?? <ArgumentFields args={activity.call.arguments} /> : null}
      <p className="aic-approval-status" role="status">{words[status].replaceAll('{name}', name)}</p>
      {approval?.result ? <p className="aic-approval-reason">{approval.result}</p> : null}
      {status === 'cosigning' && withdraw ? (
        <div className="aic-approval-actions">
          <AnswerButton act={withdraw}>{copy.cosignWithdraw}</AnswerButton>
        </div>
      ) : null}
    </div>
  );
}

function BlockedCard({ activity, label, live }: CardProps) {
  const { moduleMessages: copy } = useModuleCopy();
  const titleId = useId();
  const { allowAnyway } = activity;
  return (
    <div className="aic-approval" role="group" aria-labelledby={titleId} data-state="blocked">
      <p className="aic-approval-title" id={titleId}>
        {copy.approvalBlocked} <span className="aic-approval-action">{label}</span>
      </p>
      {activity.approval?.reason ? <p className="aic-approval-reason">{activity.approval.reason}</p> : null}
      {!live && allowAnyway ? (
        <div className="aic-approval-actions">
          <AnswerButton act={allowAnyway}>{copy.allowAnyway}</AnswerButton>
        </div>
      ) : null}
    </div>
  );
}

// The line of a declined or expired card, with the site's reason when the visitor's factor failed, such as a wrong
// code.
function SettledLine({ activity, label }: Pick<CardProps, 'activity' | 'label'>) {
  const { moduleMessages: copy } = useModuleCopy();
  const { approval } = activity;
  const word = approval?.status === 'expired' ? copy.approvalExpired : copy.approvalDeclined;
  return (
    <div className="aic-approval" data-state={approval?.status}>
      <p className="aic-approval-title">
        <span className="aic-approval-action">{label}</span> <span className="aic-approval-status">{word}</span>
      </p>
      {approval?.step === 'verify' && approval.reason ? <p className="aic-approval-note">{approval.reason}</p> : null}
    </div>
  );
}

// The card of a call whose approval is not settled by a run, or null for a call that ran.
export function ApprovalCard(props: CardProps) {
  const { approval } = props.activity;
  if (approval?.ticket) {
    return <CosignCard {...props} />;
  }
  switch (approval?.status) {
    case 'pending':
      return <PendingCard {...props} />;
    case 'blocked':
      return <BlockedCard {...props} />;
    case 'declined':
    case 'expired':
      return <SettledLine {...props} />;
    default:
      return null;
  }
}

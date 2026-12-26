// The moments that are yours: a pull request to merge, an action behind a
// gate, a rule the bot wants to remember.

import { useState, type ReactNode } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { BotDecisionState, BotLook } from '@droidex/protocol';
import { Memory, ShieldCheck, type IconComponent } from '@droidex/icons';
import { PR_STATE_BADGE } from '../../../features/pull-requests/lib/prStateBadge';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { BotAvatar } from '../BotAvatar';
import { Unfold } from '../chat/Unfold';
import { BotCard, BotCardActions, BotCardBody, BotCardHeader } from './BotCard';
import type { ApprovalRequest, BotPullRequest } from './contract';
import { CHECK_STATUS, StatusIcon, StatusNote, type BotStatus, type StatusTone } from './status';

const PR_STATE: Record<BotPullRequest['state'], { label: string; className: string }> = {
  open: { label: 'Open', className: 'text-success' },
  merged: { label: 'Merged', className: 'text-accent' },
  closed: { label: 'Closed', className: 'text-danger' },
};

/**
 * A pull request the bot is following: its checks as they land, what it fixed
 * from review, and Merge once everything is green. Merging is always yours.
 */
export function PullRequestCard({
  pr,
  fixes = [],
  merging = false,
  onMerge,
  onOpen,
}: {
  pr: BotPullRequest;
  /** Review comments already dealt with, and who did it. */
  fixes?: { text: string; by: string }[];
  merging?: boolean;
  onMerge: () => void;
  onOpen?: () => void;
}) {
  const { label, className } = PR_STATE[pr.state];
  const { icon: Icon, tone } = PR_STATE_BADGE[pr.state];
  const passed = pr.checks.filter((check) => check.state === 'passed').length;
  const failed = pr.checks.some((check) => check.state === 'failed');
  const green = passed === pr.checks.length;
  let hint = `${String(passed)} of ${String(pr.checks.length)} checks passed`;
  if (green) hint = 'All checks passed';
  else if (failed) hint = 'A check failed';
  return (
    <BotCard label={`Pull request ${String(pr.number)}`}>
      <BotCardHeader
        icon={<Icon className={`size-icon-md shrink-0 ${className}`} aria-label={label} />}
        title={
          <>
            <span className="tabular-nums">#{pr.number}</span>{' '}
            <span className="font-medium text-primary">{pr.title}</span>
          </>
        }
        meta={<span className="shrink-0 text-body text-muted">into {pr.base}</span>}
      />
      <ul className="bot-columns-checks gap-x-4 gap-y-2 px-5 py-2">
        {pr.checks.map((check) => (
          <CheckLine key={check.name} status={CHECK_STATUS[check.state]}>
            {check.name}
          </CheckLine>
        ))}
      </ul>
      {fixes.length > 0 && (
        <ul className="flex flex-col gap-2 px-5 py-2">
          {fixes.map((fix) => (
            <CheckLine key={fix.text} status="done" note={`Fixed by ${fix.by}`}>
              {fix.text}
            </CheckLine>
          ))}
        </ul>
      )}
      <BotCardActions>
        {pr.state === 'open' ? (
          <>
            <Button variant="success" loading={merging} disabled={!green} onClick={onMerge}>
              Merge
            </Button>
            {onOpen && (
              <Button variant="ghost" onClick={onOpen}>
                Open
              </Button>
            )}
            <span className="ml-auto text-body tabular-nums text-muted">{hint}</span>
          </>
        ) : (
          <>
            <Badge tone={tone} icon={Icon}>
              {label}
            </Badge>
            {onOpen && (
              <Button variant="ghost" size="sm" className="ml-auto" onClick={onOpen}>
                Open
              </Button>
            )}
          </>
        )}
      </BotCardActions>
    </BotCard>
  );
}

function CheckLine({
  status,
  note,
  children,
}: {
  status: BotStatus;
  note?: string;
  children: string;
}) {
  return (
    <li className="flex min-w-0 items-center gap-2 text-prose text-primary">
      <StatusIcon status={status} />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {note && <StatusNote status={status}>{note}</StatusNote>}
    </li>
  );
}

const DECISION_BADGE: Record<BotDecisionState, { label: string; tone: StatusTone }> = {
  open: { label: 'Needs you', tone: 'warning' },
  settling: { label: 'Needs you', tone: 'warning' },
  deferred: { label: 'Later', tone: 'warning' },
  approved: { label: 'Approved', tone: 'success' },
  denied: { label: 'Denied', tone: 'danger' },
  stale: { label: 'Out of date', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
};

export interface ApprovalAnswer {
  label: string;
  variant: 'success' | 'secondary' | 'danger' | 'ghost';
  onPick: () => void;
}

/**
 * An action the bot can't take without you: what it is, the exact command, and
 * your answer. Once it is settled only its first line stays, and opens the rest.
 */
export function ApprovalCard({
  request,
  from,
  answers,
  icon: Icon = ShieldCheck,
}: {
  request: ApprovalRequest;
  /** Who asks. */
  from?: ReactNode;
  /** The one to take first, then the ways out. None once it is settled. */
  answers: ApprovalAnswer[];
  icon?: IconComponent;
}) {
  const { state, title, action, command, reason } = request;
  const open = answers.length > 0;
  // One nobody waits on anymore can still be answered: the yes counts for the next try.
  const late = open && state === 'stale';
  const { label, tone } = DECISION_BADGE[late ? 'open' : state];
  const [unfolded, setUnfolded] = useState(false);
  return (
    <BotCard label={`${title}: ${action}`}>
      <BotCardHeader
        icon={
          <Icon
            className={cn('size-icon-md shrink-0', open ? 'text-warning' : 'text-muted')}
            aria-hidden="true"
          />
        }
        title={title}
        meta={<Badge tone={tone}>{label}</Badge>}
        fold={
          open
            ? undefined
            : {
                open: unfolded,
                onToggle: () => {
                  setUnfolded(!unfolded);
                },
              }
        }
      />
      <AnimatePresence initial={false}>
        {(open || unfolded) && (
          // Its buttons go with it as it folds.
          <Unfold key="request" arriving>
            <BotCardBody>
              {from && <div className="mb-2 flex gap-2 text-body text-secondary">{from}</div>}
              <p className="whitespace-pre-line text-pretty break-words text-prose text-primary">
                {action}
              </p>
              {command && (
                <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-elevated px-3.5 py-2.5 text-code text-secondary">
                  {command}
                </pre>
              )}
              {reason && (
                <p className="mt-2 whitespace-pre-line text-pretty text-body text-muted">
                  {reason}
                </p>
              )}
              {late && (
                <p className="mt-2 text-pretty text-body text-muted">
                  It went on without your answer. A yes still counts for the next 30 minutes, once
                  and for this exact command.
                </p>
              )}
            </BotCardBody>
            {open && (
              <BotCardActions>
                {answers.map(({ label: answer, variant, onPick }, index) => (
                  <Button
                    key={answer}
                    variant={variant}
                    loading={state === 'settling' && index === 0}
                    disabled={state === 'settling'}
                    onClick={onPick}
                  >
                    {answer}
                  </Button>
                ))}
              </BotCardActions>
            )}
          </Unfold>
        )}
      </AnimatePresence>
    </BotCard>
  );
}

/** Something the bot noticed and offers to change or take on. */
export function SuggestionCard({
  bot,
  text,
  action,
  accepted,
  onAccept,
  onDismiss,
}: {
  bot: { name: string; look: BotLook };
  text: string;
  /** The verb on the button, such as "Update". */
  action: string;
  accepted: boolean;
  onAccept: () => void;
  onDismiss: () => void;
}) {
  return (
    <BotCard label={`Suggestion from ${bot.name}`}>
      <BotCardHeader
        icon={
          <BotAvatar
            look={bot.look}
            mood={accepted ? 'done' : 'idle'}
            size={24}
            cutout="var(--surface)"
          />
        }
        title={`Suggestion from ${bot.name}`}
      />
      <BotCardBody>
        <p className="text-pretty text-prose text-primary">{text}</p>
      </BotCardBody>
      <BotCardActions>
        {accepted ? (
          <Badge tone="success">Done</Badge>
        ) : (
          <>
            <Button variant="primary" onClick={onAccept}>
              {action}
            </Button>
            <Button variant="ghost" onClick={onDismiss}>
              Not now
            </Button>
          </>
        )}
      </BotCardActions>
    </BotCard>
  );
}

/**
 * A rule the bot is about to remember, in the words it will keep. Edit them
 * first if they're not quite right; nothing is saved until you say so.
 */
export function MemoryCard({
  text,
  saved,
  onSave,
  onDismiss,
  onUndo,
}: {
  text: string;
  saved: boolean;
  onSave: (text: string) => void;
  onDismiss: () => void;
  onUndo: () => void;
}) {
  const [draft, setDraft] = useState(text);
  return (
    <BotCard label="Remember this">
      <BotCardHeader
        icon={<Memory className="size-icon-md shrink-0 text-muted" aria-hidden="true" />}
        title={saved ? 'Saved to memory' : 'Remember this?'}
        meta={
          saved && (
            <Button variant="ghost" size="sm" className="-mr-2.5" onClick={onUndo}>
              Undo
            </Button>
          )
        }
      />
      <BotCardBody>
        {saved ? (
          <p className="whitespace-pre-line text-pretty text-prose text-primary">{draft}</p>
        ) : (
          <textarea
            value={draft}
            rows={1}
            maxLength={400}
            aria-label="What to remember"
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            className="field-sizing-content block w-full resize-none rounded-md bg-field px-3 py-2 text-prose text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
          />
        )}
      </BotCardBody>
      {!saved && (
        <BotCardActions>
          <Button
            variant="primary"
            disabled={!draft.trim()}
            onClick={() => {
              onSave(draft.trim());
            }}
          >
            Save
          </Button>
          <Button variant="ghost" onClick={onDismiss}>
            Not now
          </Button>
        </BotCardActions>
      )}
    </BotCard>
  );
}

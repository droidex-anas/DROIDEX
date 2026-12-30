import { useState, type ReactNode } from 'react';
import type { PermissionRequest } from '@droidex/protocol';
import { usePermissionTranslation } from '../lib/locales/permissions';
import { DiffPreview } from './DiffView';
import { permissionDiff } from './permissionDiff';
import { ToolOutput, ToolPanel } from './transcript/row';
import { cn } from './ui/cn';
import { ChoiceRow } from './ui/Choice';

/* The parts every approval is made of, wherever it is asked: who wants what,
   the command or change in full, and the answers with what each one means. */

/** What a chat is asked for: who wants what and why, then the thing itself. */
export function Approval({
  asks,
  secret,
  why,
  waiting = 0,
  children,
}: {
  asks: string;
  /** The secret it is about, which ends the sentence in the caution colour. */
  secret?: string;
  why?: ReactNode;
  /** How many more requests wait behind this one. */
  waiting?: number;
  children: ReactNode;
}) {
  const t = usePermissionTranslation();
  return (
    <div
      role="group"
      aria-label={secret ? `${asks} ${secret}` : asks}
      className="flex flex-col gap-3 px-4 pb-2 pt-3.5"
    >
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline gap-3">
          <p className="min-w-0 flex-1 break-words text-body-strong text-primary">
            {asks}
            {secret && <span className="text-warning"> {secret}</span>}
          </p>
          {waiting > 0 && (
            <span className="shrink-0 text-caption tabular-nums text-muted">
              {t('waiting', { count: waiting })}
            </span>
          )}
        </div>
        {why && (
          <div className="max-h-32 overflow-y-auto text-pretty break-words text-body text-muted">
            {why}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

/** Text to agree to, exactly as it will run. It scrolls past a few lines, from the keyboard too. */
export function CommandBlock({
  label,
  tall = false,
  children,
}: {
  label: string;
  /** Room for a whole patch rather than a command's few lines. */
  tall?: boolean;
  children: string;
}) {
  return (
    <ToolPanel className="has-focus-visible:bg-elevated">
      <ToolOutput
        tone="strong"
        command={!tall}
        role="region"
        tabIndex={0}
        aria-label={label}
        className={cn(
          'scroll-fade-y focus-visible:outline-none',
          tall && 'max-h-56 overflow-y-auto',
        )}
      >
        {children}
      </ToolOutput>
    </ToolPanel>
  );
}

/** The change a request makes, every line of it: allowing it agrees to all of it. */
export function ChangeBlock({ detail, diff }: Pick<PermissionRequest, 'detail' | 'diff'>) {
  const t = usePermissionTranslation();
  const change = permissionDiff(diff, detail);
  if (!change) return null;
  if (change.kind === 'raw')
    return (
      <CommandBlock label={t('changes')} tall>
        {change.text}
      </CommandBlock>
    );
  return (
    <div role="region" aria-label={t('changes')}>
      <DiffPreview ops={change.change.ops} complete />
    </div>
  );
}

export interface ApprovalAnswer {
  /** Keeps focus on the same answer when its label is translated. */
  id?: string;
  label: string;
  /** What picking it does, when the label alone does not say. */
  means?: string;
  /** Picking it stops the agent asking again. */
  lasting?: boolean;
  onPick: () => void;
}

/** The answers as the access picker's rows, the one-time yes first and Deny
    last. As in an open picker one row is lit: the first at rest, then the one
    under the pointer. While an answer is on its way they stay in place,
    focusable, and send nothing more. */
export function ApprovalAnswers({
  answers,
  busy = false,
}: {
  answers: ApprovalAnswer[];
  busy?: boolean;
}) {
  const [picked, setPicked] = useState<string>();
  return (
    <div className="group/answers -mx-2 flex flex-col">
      {answers.map(({ label, id = label, means, lasting, onPick }) => (
        <ChoiceRow
          key={id}
          label={label}
          description={means}
          lasting={lasting}
          sending={busy && picked === id}
          className="first:before:bg-raised-hover group-hover/answers:[&:not(:hover)]:before:bg-transparent"
          aria-disabled={busy || undefined}
          onClick={(event) => {
            // The second click of a double click may land on the request that follows.
            if (busy || event.detail > 1) return;
            setPicked(id);
            onPick();
          }}
        />
      ))}
    </div>
  );
}

import { useRef, type ReactNode } from 'react';
import type { PermissionRequest } from '@droidex/protocol';
import { DiffPreview } from '../../components/DiffView';
import { permissionDiff } from '../../components/permissionDiff';
import { ToolOutput, ToolPanel } from '../../components/transcript/row';
import { Button } from '../../components/ui/Button';
import { useScrolling } from '../../components/ui/useScrolling';

/* What an approval asks, read in full before it is answered: one sentence of
   what it wants, the command exactly as it will run or the change it makes,
   why, then Deny and Approve. */
export function ApprovalBody({
  sentence,
  command,
  request,
  why,
  note,
  busy,
  archived,
  onAnswer,
}: {
  sentence: string;
  command?: string;
  /** The worker's own request, whose detail and change are what it would do. */
  request?: Pick<PermissionRequest, 'detail' | 'diff'>;
  why?: string;
  /** Why it cannot be approved here; only Deny is offered then. */
  note?: string;
  busy: boolean;
  archived: boolean;
  onAnswer: (approve: boolean) => void;
}) {
  const detail = request?.detail.trim();
  // A gate's own words often carry the request's whole command already.
  const shownDetail = detail && detail !== command && !sentence.includes(detail) ? detail : '';
  const change = request ? permissionDiff(request.diff, request.detail) : null;
  return (
    <div className="flex flex-col gap-2 px-2 pb-1 pt-1">
      {/* A gate's words can run long; they scroll in a block of their own. */}
      <Bounded label="Approval">{sentence}</Bounded>
      {command && <CommandBlock label="Command" text={command} />}
      {shownDetail && <CommandBlock label="Request" text={shownDetail} />}
      {change?.kind === 'parsed' && (
        <div role="region" aria-label="Changes">
          <DiffPreview ops={change.change.ops} complete />
        </div>
      )}
      {change?.kind === 'raw' && <CommandBlock label="Changes" text={change.text} />}
      {why && <p className="break-words text-body text-muted">{why}</p>}
      {note && <p className="text-caption text-muted">{note}</p>}
      {archived ? (
        <p className="text-caption text-muted">Unarchive the project to answer.</p>
      ) : (
        <ApprovalButtons approvable={!note} busy={busy} onAnswer={onAnswer} />
      )}
    </div>
  );
}

/* Deny, then Approve as the primary action; while the answer is on its way
   they stay in place, focusable, and send nothing more. */
function ApprovalButtons({
  approvable,
  busy,
  onAnswer,
}: {
  approvable: boolean;
  busy: boolean;
  onAnswer: (approve: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-end gap-2">
      {busy && <span className="mr-auto text-caption text-muted">Sending…</span>}
      <Button
        variant="ghost"
        aria-disabled={busy}
        onClick={() => {
          if (!busy) onAnswer(false);
        }}
      >
        Deny
      </Button>
      {approvable && (
        <Button
          variant="primary"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onAnswer(true);
          }}
        >
          Approve
        </Button>
      )}
    </div>
  );
}

/* Exactly as it will run, in the transcript's code block, read by scrolling it, from the keyboard too. */
function CommandBlock({ label, text }: { label: string; text: string }) {
  return (
    <ToolPanel tone="recessed">
      <ToolOutput
        tone="faint"
        command
        role="region"
        tabIndex={0}
        aria-label={label}
        className="focus-visible:outline-none"
      >
        {text}
      </ToolOutput>
    </ToolPanel>
  );
}

function Bounded({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useScrolling(ref);
  return (
    <div
      ref={ref}
      role="region"
      tabIndex={0}
      aria-label={label}
      className="scrollbar-while-scrolling scroll-fade-y max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md text-body-strong text-primary focus-visible:bg-elevated focus-visible:outline-none"
    >
      {children}
    </div>
  );
}

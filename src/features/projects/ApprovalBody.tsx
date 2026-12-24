import { useRef, type ReactNode } from 'react';
import type { PermissionRequest } from '@droidex/protocol';
import { ApprovalAnswers, ChangeBlock, CommandBlock } from '../../components/Approval';
import { useScrolling } from '../../components/ui/useScrolling';

/* What another chat's approval asks, read in full before it is answered: one
   sentence of what it wants, the command exactly as it will run or the change
   it makes, why, then the answers. */
export function ApprovalBody({
  sentence,
  command,
  request,
  why,
  note,
  allowLabel,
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
  allowLabel: string;
  busy: boolean;
  archived: boolean;
  onAnswer: (approve: boolean) => void;
}) {
  const detail = request?.detail.trim();
  // A gate's own words often carry the request's whole command already.
  const shownDetail = detail && detail !== command && !sentence.includes(detail) ? detail : '';
  return (
    <div className="flex flex-col gap-2 px-2 pb-1 pt-1">
      {/* A gate's words can run long; they scroll in a block of their own. */}
      <Bounded label="Approval">{sentence}</Bounded>
      {command && <CommandBlock label="Command">{command}</CommandBlock>}
      {shownDetail && <CommandBlock label="Request">{shownDetail}</CommandBlock>}
      {request && <ChangeBlock detail={request.detail} diff={request.diff} />}
      {why && <p className="break-words text-body text-muted">{why}</p>}
      {note && <p className="text-caption text-muted">{note}</p>}
      {archived ? (
        <p className="text-caption text-muted">Unarchive the project to answer.</p>
      ) : (
        <ApprovalAnswers
          busy={busy}
          answers={[
            ...(note
              ? []
              : [
                  {
                    label: allowLabel,
                    onPick: () => {
                      onAnswer(true);
                    },
                  },
                ]),
            {
              label: 'Deny',
              onPick: () => {
                onAnswer(false);
              },
            },
          ]}
        />
      )}
    </div>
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

import { useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Monitor, Server, X } from '@droidex/icons';
import type { YourPcsAnswers } from '@droidex/protocol/wire';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Collapse } from '../../components/ui/Collapse';
import { FoldingRow } from '../../components/ui/FoldingRow';
import { RowCaret } from '../../components/ui/Row';
import { StatusText } from '../../components/ui/StatusText';
import { listed } from '../../lib/secrets';
import { thisComputer } from '../../lib/thisComputer';
import { yourPcsApi, type Pc, type usePcRows } from './yourPcs';

const KIND_ICON = { computer: Monitor, worker: Server };

/** Which way the list is read: who may control this computer, or what it controls. */
type Side = 'here' | 'there';
type PcRowsState = ReturnType<typeof usePcRows>;

/** The linked PCs as rows of a card. One that stands on both sides is the same row with another end. */
export function PcRows({
  side,
  list,
  rows = list.rows,
  isWorkerHere = false,
}: {
  side: Side;
  list: PcRowsState;
  rows?: PcRowsState['rows'];
  isWorkerHere?: boolean;
}) {
  return (
    <AnimatePresence initial={false}>
      {rows.map(({ pc, removal }) => (
        <PcRow
          key={pc.id}
          pc={pc}
          side={side}
          isWorkerHere={isWorkerHere}
          list={list}
          isRemoving={removal !== undefined}
          left={removal?.left ?? null}
        />
      ))}
    </AnimatePresence>
  );
}

/** The line under the name says what the other side shows, so one PC never reads as two. */
function relation(pc: Pc, side: Side, isWorkerHere: boolean): string {
  if (pc.kind === 'worker') return 'Worker';
  if (!pc.canControl) return `Computer · can’t control ${thisComputer()}`;
  if (isWorkerHere) return 'Computer';
  return side === 'here'
    ? 'Computer · you control it too'
    : `Computer · controls ${thisComputer()} too`;
}

function explained(pc: Pc, side: Side): string | null {
  if (side === 'here')
    return pc.canControl
      ? 'It can run anything here, as you.'
      : 'New commands are refused. One that is running finishes.';
  if (pc.isOn !== false) return null;
  return pc.kind === 'computer'
    ? 'It is on while DROIDEX is open there.'
    : 'It is on while the worker runs there.';
}

/** The focus goes on to another PC, or else back to the tab they were on. */
function focusPast(row: HTMLElement) {
  const next = [row.nextElementSibling, row.previousElementSibling]
    .map((each) => each?.querySelector<HTMLElement>('button[aria-expanded]'))
    .find(Boolean);
  const tab = row.closest('[role="tabpanel"]')?.getAttribute('aria-labelledby');
  (next ?? document.getElementById(tab ?? ''))?.focus();
}

/** One PC. Once removed, its row tells what that left behind until it is dismissed. */
function PcRow({
  pc,
  side,
  isWorkerHere,
  list: { hold, tell, release },
  isRemoving,
  left,
}: {
  pc: Pc;
  side: Side;
  isWorkerHere: boolean;
  list: PcRowsState;
  isRemoving: boolean;
  left: YourPcsAnswers['remove'] | null;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [result, setResult] = useState<{ text: string; isError: boolean } | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const Icon = KIND_ICON[pc.kind];
  const isBusy = isChecking || isRemoving;
  const explanation = explained(pc, side);

  const fail = (text: string) => {
    setResult({ text, isError: true });
  };
  const check = async () => {
    setIsChecking(true);
    setResult(null);
    const answer = await yourPcsApi().ping({ id: pc.id });
    setIsChecking(false);
    if (answer.ok) setResult({ text: `Answered in ${String(answer.value.ms)} ms`, isError: false });
    else {
      fail(answer.error);
      // Only this makes the engine note that the PC is off, which then comes through `onChanged`.
      void yourPcsApi().state();
    }
  };
  const setControl = async (allowed: boolean) => {
    const answer = await yourPcsApi().control({ id: pc.id, allowed });
    if (answer.ok) return;
    setIsOpen(true);
    fail(answer.error);
  };
  const moveFocus = () => {
    const row = rowRef.current;
    const { activeElement } = document;
    // The pressed button was busy and lost the focus, unless the user has moved it since.
    if (row && (activeElement === document.body || row.contains(activeElement))) focusPast(row);
  };
  const remove = async () => {
    setResult(null);
    hold(pc);
    const answer = await yourPcsApi().remove({ id: pc.id });
    if (!answer.ok) {
      release(pc);
      fail(answer.error);
      return;
    }
    moveFocus();
    const { untold, linkedThere } = answer.value;
    if (untold.length + linkedThere.length > 0) tell(pc, answer.value);
    else release(pc);
  };

  return (
    <FoldingRow ref={rowRef}>
      {left ? (
        <RemovedRow
          pc={pc}
          left={left}
          onDismiss={() => {
            moveFocus();
            release(pc);
          }}
        />
      ) : (
        <div className="flex items-center pr-4 transition-colors hover:bg-raised-hover">
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => {
              setIsOpen(!isOpen);
            }}
            className="flex min-w-0 flex-1 items-center gap-3 py-3.5 pl-4 pr-3 text-left focus-visible:-outline-offset-2"
          >
            <Icon
              className="mt-0.5 size-icon-md shrink-0 self-start text-muted"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2">
                <span title={pc.name} className="truncate text-body-strong text-primary">
                  {pc.name}
                </span>
                <RowCaret open={isOpen} />
              </span>
              <span className="mt-0.5 block truncate text-caption text-muted">
                {relation(pc, side, isWorkerHere)}
              </span>
            </span>
            {side === 'there' &&
              (pc.isOn ? (
                <StatusText>On</StatusText>
              ) : (
                <span className="text-body text-muted">
                  {pc.isOn === null ? 'Checking' : 'Off'}
                </span>
              ))}
          </button>
          {side === 'here' && (
            <Switch
              label={`${pc.name} can control ${thisComputer()}`}
              checked={pc.canControl}
              onChange={(allowed) => void setControl(allowed)}
            />
          )}
        </div>
      )}
      <Collapse open={isOpen && !left}>
        <div className="space-y-3 pb-4 pl-11 pr-4 pt-1">
          {explanation && <p className="text-pretty text-caption text-muted">{explanation}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" loading={isChecking} disabled={isBusy} onClick={() => void check()}>
              Check connection
            </Button>
            <Button
              size="sm"
              variant="danger"
              loading={isRemoving}
              disabled={isBusy}
              onClick={() => void remove()}
            >
              Remove
            </Button>
            <p
              role={result?.isError ? 'alert' : 'status'}
              className={cn(
                'min-w-0 text-pretty text-caption',
                !result && 'text-muted',
                result && (result.isError ? 'text-danger' : 'text-secondary'),
              )}
            >
              {result?.text ?? (pc.kind === 'computer' && 'Remove ends the link both ways.')}
            </p>
          </div>
        </div>
      </Collapse>
    </FoldingRow>
  );
}

function RemovedRow({
  pc,
  left: { untold, linkedThere },
  onDismiss,
}: {
  pc: Pc;
  left: YourPcsAnswers['remove'];
  onDismiss: () => void;
}) {
  const Icon = KIND_ICON[pc.kind];
  const isOne = linkedThere.length === 1;
  return (
    <div role="status" className="flex items-start gap-3 bg-elevated/70 py-3.5 pl-4 pr-3">
      <Icon className="mt-0.5 size-icon-md shrink-0 text-muted" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-pretty text-body-strong text-primary [overflow-wrap:anywhere]">
          {pc.name} is removed
        </p>
        <div className="mt-0.5 space-y-1 text-pretty text-caption text-secondary [overflow-wrap:anywhere]">
          {linkedThere.length > 0 && (
            <p>
              {listed(linkedThere)} {isOne ? 'is' : 'are'} gone here too, but still linked with{' '}
              {pc.name}, which can still control {isOne ? 'it' : 'them'}.
            </p>
          )}
          {untold.length > 0 && (
            <p>
              {listed(untold)} can’t be reached now and {untold.length === 1 ? 'learns' : 'learn'}{' '}
              of it later.
            </p>
          )}
        </div>
      </div>
      <Button variant="ghost" size="sm" icon={X} aria-label="Dismiss" onClick={onDismiss} />
    </div>
  );
}

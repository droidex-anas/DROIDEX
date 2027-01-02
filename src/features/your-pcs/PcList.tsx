import { useRef, useState } from 'react';
import { Monitor, Server, X } from '@droidex/icons';
import type { YourPcs, YourPcsAnswers } from '@droidex/protocol/wire';
import { Switch } from '../../components/Switch';
import { SettingRow } from '../../components/settingsKit';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { cn } from '../../components/ui/cn';
import { Collapse } from '../../components/ui/Collapse';
import { RowCaret } from '../../components/ui/Row';
import { StatusText } from '../../components/ui/StatusText';
import { listed } from '../../lib/secrets';
import { yourPcsApi, type Pc, type usePcRows } from './yourPcs';

const KIND_ICON = { computer: Monitor, worker: Server };

/** The linked PCs, and before them the computers that wait to be allowed. */
export function PcList({
  waiting,
  list: { rows, hold, release },
}: {
  waiting: YourPcs['waiting'];
  list: ReturnType<typeof usePcRows>;
}) {
  return (
    <Card>
      {waiting.map((pc) => (
        <WaitingRow key={pc.id} pc={pc} />
      ))}
      {rows.map((pc) => (
        <PcRow
          key={pc.id}
          pc={pc}
          onHold={() => {
            hold(pc);
          }}
          onRelease={() => {
            release(pc);
          }}
        />
      ))}
    </Card>
  );
}

function WaitingRow({ pc: { id, name } }: { pc: YourPcs['waiting'][number] }) {
  const [busy, setBusy] = useState<'allow' | 'remove' | null>(null);
  const [error, setError] = useState('');
  const answer = async (call: 'allow' | 'remove') => {
    setBusy(call);
    const result = await yourPcsApi()[call]({ id });
    setBusy(null);
    if (!result.ok) setError(result.error);
  };
  return (
    <SettingRow
      icon={<Monitor className="size-icon-md shrink-0 text-muted" aria-hidden="true" />}
      label={
        <span title={name} className="block truncate text-body-strong">
          {name}
        </span>
      }
      description={
        error ? (
          <span role="alert" className="text-danger">
            {error}
          </span>
        ) : (
          <>
            <span className="text-warning">Waiting for you.</span> Once allowed, it can control this
            computer.
          </>
        )
      }
    >
      <div className="flex gap-2">
        <Button
          variant="ghost"
          loading={busy === 'remove'}
          disabled={busy !== null}
          onClick={() => void answer('remove')}
        >
          Turn away
        </Button>
        <Button
          loading={busy === 'allow'}
          disabled={busy !== null}
          onClick={() => void answer('allow')}
        >
          Allow
        </Button>
      </div>
    </SettingRow>
  );
}

/** One PC. Once removed, its row tells what that left behind until it is dismissed. */
function PcRow({ pc, onHold, onRelease }: { pc: Pc; onHold: () => void; onRelease: () => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const [busy, setBusy] = useState<'ping' | 'remove' | null>(null);
  const [result, setResult] = useState<{ text: string; isError: boolean } | null>(null);
  const [removed, setRemoved] = useState<YourPcsAnswers['remove'] | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const Icon = KIND_ICON[pc.kind];
  const isComputer = pc.kind === 'computer';

  const fail = (text: string) => {
    setResult({ text, isError: true });
  };
  const check = async () => {
    setBusy('ping');
    setResult(null);
    const answer = await yourPcsApi().ping({ id: pc.id });
    setBusy(null);
    if (answer.ok) setResult({ text: `Answered in ${String(answer.value.ms)} ms`, isError: false });
    else {
      fail(answer.error);
      // Only this makes the engine note that the PC is off, which then comes through `onChanged`.
      void yourPcsApi().state();
    }
  };
  const setControl = async (allowed: boolean) => {
    const answer = await yourPcsApi().control({ id: pc.id, allowed });
    if (!answer.ok) fail(answer.error);
  };
  const focusNextRow = () => {
    const row = rowRef.current;
    const { activeElement } = document;
    // The pressed button was busy and lost the focus, unless the user has moved it since.
    if (!row || (activeElement !== document.body && !row.contains(activeElement))) return;
    const next = row.nextElementSibling ?? row.previousElementSibling;
    next?.querySelector('button')?.focus();
  };
  const remove = async () => {
    setBusy('remove');
    setResult(null);
    onHold();
    const answer = await yourPcsApi().remove({ id: pc.id });
    setBusy(null);
    if (!answer.ok) {
      onRelease();
      fail(answer.error);
      return;
    }
    focusNextRow();
    const { untold, linkedThere } = answer.value;
    if (untold.length + linkedThere.length > 0) setRemoved(answer.value);
    else onRelease();
  };

  if (removed)
    return (
      <div ref={rowRef}>
        <RemovedRow
          pc={pc}
          removed={removed}
          onDismiss={() => {
            focusNextRow();
            onRelease();
          }}
        />
      </div>
    );
  return (
    <div ref={rowRef}>
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => {
          setIsOpen(!isOpen);
        }}
        className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-raised-hover focus-visible:-outline-offset-2"
      >
        <Icon className="size-icon-md shrink-0 text-muted" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span title={pc.name} className="truncate text-body-strong text-primary">
              {pc.name}
            </span>
            <RowCaret open={isOpen} />
          </span>
          <span className="mt-0.5 block truncate text-caption text-muted">
            {isComputer
              ? `Computer · ${pc.canControl ? 'can' : 'can’t'} control this computer`
              : 'Worker'}
          </span>
        </span>
        {pc.isOn ? (
          <StatusText>On</StatusText>
        ) : (
          <span className="text-body text-muted">{pc.isOn === null ? 'Checking' : 'Off'}</span>
        )}
      </button>
      <Collapse open={isOpen}>
        <div className="space-y-4 pb-4 pl-11 pr-4 pt-1">
          {pc.isOn === false && (
            <p className="text-pretty text-caption text-muted">
              {isComputer
                ? 'It is on while DROIDEX is open there.'
                : 'It is on while the worker runs there.'}
            </p>
          )}
          {isComputer && (
            <div className="flex items-center gap-4">
              <div className="min-w-0 flex-1">
                <p className="text-body text-primary">Can control this computer</p>
                <p className="mt-0.5 text-pretty text-caption text-muted">
                  {pc.canControl
                    ? 'It can run anything here, as you.'
                    : 'New commands are refused. One that is running finishes.'}
                </p>
              </div>
              <Switch
                label={`${pc.name} can control this computer`}
                checked={pc.canControl}
                onChange={(allowed) => void setControl(allowed)}
              />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              loading={busy === 'ping'}
              disabled={busy !== null}
              onClick={() => void check()}
            >
              Check connection
            </Button>
            <Button
              size="sm"
              variant="ghost"
              loading={busy === 'remove'}
              disabled={busy !== null}
              onClick={() => void remove()}
            >
              Remove
            </Button>
            {result && (
              <p
                role={result.isError ? 'alert' : 'status'}
                className={cn(
                  'ml-1 min-w-0 text-pretty text-caption',
                  result.isError ? 'text-danger' : 'text-secondary',
                )}
              >
                {result.text}
              </p>
            )}
          </div>
        </div>
      </Collapse>
    </div>
  );
}

function RemovedRow({
  pc,
  removed: { untold, linkedThere },
  onDismiss,
}: {
  pc: Pc;
  removed: YourPcsAnswers['remove'];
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

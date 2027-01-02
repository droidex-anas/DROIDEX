import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Copy } from '@droidex/icons';
import type { PcKind, YourPcs } from '@droidex/protocol/wire';
import { useCopiedFlash } from '../../components/transcript/primitives';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Field';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { dismissRemoteApproval, holdPcApprovals } from '../../lib/remoteApprovalUi';
import { listed } from '../../lib/secrets';
import { thisComputer } from '../../lib/thisComputer';
import { CheckSwap } from '../remote/CheckSwap';
import { newDraft } from '../tabs/tabStrip';
import { Machine, PcPicture } from './PcPicture';
import { yourPcsApi, type WaitingPc } from './yourPcs';

/** As long as the link holds: JOIN_MS in sidecar/src/link/myPcs.ts. */
const LINK_MS = 10 * 60_000;

interface LinkStep {
  at: 'link';
  kind: PcKind;
  link: string;
  note: string | null;
  /** Who was there when the link was made, to tell who came by it. */
  before: ReadonlySet<string>;
}
interface AllowStep {
  at: 'allow';
  pc: WaitingPc;
}
interface LinkedStep {
  at: 'linked';
  kind: PcKind;
  name: string;
  untold: string[];
}

/** A worker is in as soon as it has used the link; a computer waits to be allowed. */
function whoCame({ kind, before }: LinkStep, { pcs, waiting }: YourPcs) {
  const asking = waiting.find(({ id }) => !before.has(id));
  if (asking) return { at: 'allow', pc: asking } satisfies AllowStep;
  const joined =
    kind === 'worker' ? pcs.find((pc) => pc.kind === 'worker' && !before.has(pc.id)) : undefined;
  return joined && ({ at: 'linked', kind, name: joined.name, untold: [] } satisfies LinkedStep);
}

/**
 * From the pick of what it is to the linked PC, or from a computer that waits. Closing it
 * leaves the link, and the computer waiting, as they are.
 */
export function AddPcDialog({
  state,
  allow: waiting,
  onClose,
}: {
  state: YourPcs;
  /** Opens on this computer's question. */
  allow?: WaitingPc;
  onClose: () => void;
}) {
  const [step, setStep] = useState<{ at: 'pick' } | LinkStep | AllowStep | LinkedStep>(
    waiting ? { at: 'allow', pc: waiting } : { at: 'pick' },
  );
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(holdPcApprovals, []);

  const came = step.at === 'link' && whoCame(step, state);
  if (came) {
    setStep(came);
    setError('');
  }

  const close = () => {
    if (step.at === 'allow') dismissRemoteApproval(step.pc.id);
    onClose();
  };
  const isGone =
    step.at === 'allow' &&
    !isBusy &&
    error === '' &&
    !state.waiting.some(({ id }) => id === step.pc.id);
  useEffect(() => {
    if (isGone) onClose();
  }, [isGone, onClose]);

  const makeLink = async (kind: PcKind) => {
    const before = new Set([...state.pcs, ...state.waiting].map(({ id }) => id));
    setIsBusy(true);
    setError('');
    const answer = await yourPcsApi().invite({ kind });
    setIsBusy(false);
    if (answer.ok) setStep({ at: 'link', kind, before, ...answer.value });
    else setError(answer.error);
  };
  const allow = async ({ id, name }: WaitingPc) => {
    setIsBusy(true);
    setError('');
    const answer = await yourPcsApi().allow({ id });
    setIsBusy(false);
    if (answer.ok) setStep({ at: 'linked', kind: 'computer', name, untold: answer.value.untold });
    else setError(answer.error);
  };
  const turnAway = async ({ id }: WaitingPc) => {
    setIsBusy(true);
    setError('');
    const answer = await yourPcsApi().remove({ id });
    setIsBusy(false);
    if (answer.ok) close();
    else setError(answer.error);
  };

  // Each step is a component of its own, so a focused button never turns into "Allow".
  return (
    <Dialog size="form" step={step.at} onClose={close} dismissible={!isBusy}>
      {step.at === 'pick' && (
        <PickKind isBusy={isBusy} onPick={(kind) => void makeLink(kind)} onClose={onClose} />
      )}
      {step.at === 'link' && (
        <UseLink
          here={state.name}
          step={step}
          isBusy={isBusy}
          onRenew={() => void makeLink(step.kind)}
          onBack={() => {
            setStep({ at: 'pick' });
          }}
          onClose={onClose}
        />
      )}
      {step.at === 'allow' && (
        <AllowComputer
          here={state.name}
          name={step.pc.name}
          isBusy={isBusy}
          onTurnAway={() => void turnAway(step.pc)}
          onAllow={() => void allow(step.pc)}
        />
      )}
      {step.at === 'linked' && <Linked here={state.name} step={step} onClose={onClose} />}
      {error && (
        <p role="alert" className="mt-3 text-pretty text-caption text-danger">
          {error}
        </p>
      )}
    </Dialog>
  );
}

function PickKind({
  isBusy,
  onPick,
  onClose,
}: {
  isBusy: boolean;
  onPick: (kind: PcKind) => void;
  onClose: () => void;
}) {
  return (
    <>
      <DialogTitle>Add a PC</DialogTitle>
      <div className="mt-4 grid grid-cols-2 gap-3 phone:grid-cols-1">
        <KindCard
          kind="computer"
          label="Computer"
          description="It has DROIDEX. Each of the two can run commands on the other."
          disabled={isBusy}
          onPick={onPick}
        />
        <KindCard
          kind="worker"
          label="Worker"
          description="It needs no app and no screen, like a server. It only runs commands."
          disabled={isBusy}
          onPick={onPick}
        />
      </div>
      <DialogActions>
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
      </DialogActions>
    </>
  );
}

function KindCard({
  kind,
  label,
  description,
  disabled,
  onPick,
}: {
  kind: PcKind;
  label: string;
  description: string;
  disabled: boolean;
  onPick: (kind: PcKind) => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        onPick(kind);
      }}
      className="flex select-none flex-col rounded-lg bg-elevated p-2 text-left transition duration-150 ease-out enabled:hover:bg-active enabled:active:scale-97"
    >
      <span className="flex w-full justify-center rounded-md bg-bg py-6">
        <Machine kind={kind} />
      </span>
      <span className="px-2 pb-2 pt-3">
        <span className="block text-body-strong text-primary">{label}</span>
        <span className="mt-1 block text-pretty text-caption text-muted">{description}</span>
      </span>
    </button>
  );
}

function UseLink({
  here,
  step: { kind, link, note },
  isBusy,
  onRenew,
  onBack,
  onClose,
}: {
  here: string;
  step: LinkStep;
  isBusy: boolean;
  onRenew: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const isWorker = kind === 'worker';
  return (
    <>
      <DialogTitle>Add a {kind}</DialogTitle>
      <DialogBody>
        <div className="mt-2">
          <PcPicture
            here={here}
            there={isWorker ? 'Your worker' : 'Your other computer'}
            kind={kind}
            stage="waiting"
          />
        </div>
        <ol className="mt-6 space-y-4">
          <Step
            number={1}
            title={isWorker ? 'Get the other PC ready' : 'On the other computer, open DROIDEX'}
          >
            {isWorker
              ? 'It needs Git and Node 22.13 or newer.'
              : 'Go to Settings, Connections, and choose Paste a link.'}
          </Step>
          <Step
            number={2}
            title={isWorker ? 'Run this there, and keep it running' : 'Paste this link there'}
          >
            <LinkField
              key={link}
              value={isWorker ? `npx -y droidex serve ${link}` : link}
              isCommand={isWorker}
              isRenewing={isBusy}
              onRenew={onRenew}
            />
          </Step>
        </ol>
        {note && <p className="mt-4 pl-7 text-pretty text-caption text-secondary">{note}</p>}
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden="true" className="w-4 shrink-0 text-body tabular-nums text-muted">
        {number}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-body-strong text-primary">{title}</p>
        <div className="mt-1 text-pretty text-body text-muted">{children}</div>
      </div>
    </li>
  );
}

function LinkField({
  value,
  isCommand,
  isRenewing,
  onRenew,
}: {
  value: string;
  isCommand: boolean;
  isRenewing: boolean;
  onRenew: () => void;
}) {
  const [isOver, setIsOver] = useState(false);
  const { copied, copy } = useCopiedFlash();
  const copyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // What was pressed to get here is gone, so the focus moves on to what comes next.
    copyRef.current?.focus();
    const timer = window.setTimeout(() => {
      setIsOver(true);
    }, LINK_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, []);
  return (
    <>
      <div className="mt-2 flex gap-2">
        <Input
          readOnly
          aria-label={isCommand ? 'Command' : 'Link'}
          value={value}
          disabled={isOver}
          className={isCommand ? 'font-mono text-code' : undefined}
          onFocus={(event) => {
            event.target.select();
          }}
        />
        {isOver ? (
          <Button variant="primary" loading={isRenewing} onClick={onRenew}>
            New link
          </Button>
        ) : (
          <Button
            ref={copyRef}
            variant="primary"
            icon={
              <CheckSwap swapped={copied} checkClassName="size-icon-md">
                <Copy className="size-icon-md" aria-hidden="true" />
              </CheckSwap>
            }
            onClick={() => {
              copy(value);
            }}
          >
            {isCommand ? 'Copy command' : 'Copy link'}
          </Button>
        )}
      </div>
      <p className="mt-2 text-caption text-muted">
        {isOver ? 'This link has run out.' : 'Works once, for ten minutes.'}
      </p>
    </>
  );
}

function AllowComputer({
  here,
  name,
  isBusy,
  onTurnAway,
  onAllow,
}: {
  here: string;
  name: string;
  isBusy: boolean;
  onTurnAway: () => void;
  onAllow: () => void;
}) {
  return (
    <>
      <DialogTitle className="[overflow-wrap:anywhere]">Allow {name}?</DialogTitle>
      <DialogBody>
        <div className="mt-2">
          <PcPicture here={here} there={name} kind="computer" stage="asking" />
        </div>
        <p className="mt-4 text-pretty text-body text-secondary">
          It used your link. Once allowed, it can control {thisComputer()}: it can run anything
          here, as you. You can turn that off later.
        </p>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" disabled={isBusy} onClick={onTurnAway}>
          Turn away
        </Button>
        <Button variant="primary" loading={isBusy} onClick={onAllow}>
          Allow
        </Button>
      </DialogActions>
    </>
  );
}

function Linked({
  here,
  step: { kind, name, untold },
  onClose,
}: {
  here: string;
  step: LinkedStep;
  onClose: () => void;
}) {
  const { getState } = useStoreApi();
  const dispatch = useStoreDispatch();
  const example = `Run the tests on ${name}`;
  const startChat = () => {
    onClose();
    const state = getState();
    if (state.settingsOpen) dispatch({ type: 'TOGGLE_SETTINGS' });
    dispatch({ type: 'START_CHAT', ...newDraft(state, 'chat') });
    dispatch({ type: 'SEED_COMPOSER', text: example });
  };
  return (
    <>
      <DialogTitle className="[overflow-wrap:anywhere]">{name} is linked</DialogTitle>
      <DialogBody>
        <div className="mt-2">
          <PcPicture here={here} there={name} kind={kind} stage="linked" />
        </div>
        <p className="mt-4 text-body text-secondary">Ask for it in a new chat, like this:</p>
        <p className="ml-auto mt-3 w-fit max-w-bubble rounded-lg bg-prompt-bubble px-4 py-3 text-prose text-primary [overflow-wrap:anywhere]">
          {example}
        </p>
        <p className="mt-4 text-pretty text-caption text-muted">
          The first run can take a few minutes, because it sends the whole project. After that, only
          what changed.
        </p>
        {untold.length > 0 && (
          <p className="mt-1 text-pretty text-caption text-muted">
            {listed(untold)} can’t be reached now and will see it later.
          </p>
        )}
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
        <Button variant="primary" autoFocus onClick={startChat}>
          New chat
        </Button>
      </DialogActions>
    </>
  );
}

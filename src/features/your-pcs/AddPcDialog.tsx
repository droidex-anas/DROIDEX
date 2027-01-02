import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { YourPcsAnswers } from '@droidex/protocol/wire';
import { Button } from '../../components/ui/Button';
import { CodeField } from '../../components/ui/CodeField';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { listed } from '../../lib/secrets';
import { thisComputer } from '../../lib/thisComputer';
import { newDraft } from '../tabs/tabStrip';
import { PC_CODE } from './pcCode';
import { PcPicture } from './PcPicture';
import { PictureDialog, PictureWords } from '../connections/PictureDialog';
import { yourPcsApi } from './yourPcs';
import './pcCode.css';

type Step =
  | { at: 'code'; error: string }
  | { at: 'confirm'; pc: YourPcsAnswers['find'] }
  | { at: 'linked'; pc: YourPcsAnswers['add'] };

/** From the code that another PC shows to the two being linked. That PC says itself what it is. */
export function AddPcDialog({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>({ at: 'code', error: '' });
  const [isAdding, setIsAdding] = useState(false);
  /** Link was pressed, so the PC is linked or about to be. */
  const isLinking = useRef(false);

  // However this closes, a PC that was not linked is let go and shows a new code. Nothing here
  // ever removes one that is linked. A reload or a closed window runs no cleanup.
  useEffect(() => {
    const letGo = () => {
      if (!isLinking.current) void yourPcsApi().dropFound();
    };
    window.addEventListener('pagehide', letGo);
    return () => {
      window.removeEventListener('pagehide', letGo);
      letGo();
    };
  }, []);

  const find = async (code: string) => {
    const answer = await yourPcsApi().find({ code });
    if (!answer.ok) return answer.error;
    setStep({ at: 'confirm', pc: answer.value });
    return '';
  };
  const add = async () => {
    isLinking.current = true;
    setIsAdding(true);
    const answer = await yourPcsApi().add();
    isLinking.current = answer.ok;
    setIsAdding(false);
    // The code is used up by now, so what went wrong is told where the next one is typed.
    setStep(answer.ok ? { at: 'linked', pc: answer.value } : { at: 'code', error: answer.error });
  };

  const kind = step.at === 'code' ? 'computer' : step.pc.kind;
  const stage = ({ code: 'waiting', confirm: 'asking', linked: 'linked' } as const)[step.at];
  return (
    <PictureDialog
      picture={<PcPicture kind={kind} stage={stage} />}
      step={step.at}
      isBusy={isAdding}
      onClose={onClose}
    >
      {step.at === 'code' && <TypeCode problem={step.error} onFind={find} />}
      {step.at === 'confirm' && (
        <Confirm pc={step.pc} isBusy={isAdding} onCancel={onClose} onLink={() => void add()} />
      )}
      {step.at === 'linked' && <Linked pc={step.pc} onClose={onClose} />}
    </PictureDialog>
  );
}

/** The last character starts the search, so there is no button to press. */
function TypeCode({
  problem,
  onFind,
}: {
  /** Why the last code came to nothing. */
  problem: string;
  onFind: (code: string) => Promise<string>;
}) {
  const [code, setCode] = useState('');
  const [isLooking, setIsLooking] = useState(false);
  const [error, setError] = useState(problem);
  const find = async (typed: string) => {
    setIsLooking(true);
    setError(await onFind(typed));
    setIsLooking(false);
    // A code that failed is used up: the other PC shows a new one.
    setCode('');
  };
  let help: ReactNode = (
    <>
      No DROIDEX there? Run{' '}
      <code className="select-all font-mono text-code text-secondary">npx droidex</code> in a
      terminal. It needs Git and Node 22.13 or newer.
    </>
  );
  if (isLooking) help = 'Looking for it';
  else if (error) help = <span className="text-danger">{error}</span>;
  return (
    <>
      <PictureWords title="Add a PC">
        On the other PC, open Connections in DROIDEX and choose Connect this PC.
      </PictureWords>
      <div className="mt-6 flex w-full justify-center">
        <CodeField
          format={PC_CODE}
          size="lg"
          value={code}
          busy={isLooking}
          invalid={error !== ''}
          onChange={(typed) => {
            setCode(typed);
            setError('');
          }}
          onComplete={(typed) => void find(typed)}
        />
      </div>
      <div
        aria-live="polite"
        className="pc-code-help mt-4 max-w-sm text-balance text-caption text-muted"
      >
        {help}
      </div>
    </>
  );
}

function Confirm({
  pc: { name, kind, note },
  isBusy,
  onCancel,
  onLink,
}: {
  pc: YourPcsAnswers['find'];
  isBusy: boolean;
  onCancel: () => void;
  onLink: () => void;
}) {
  return (
    <>
      <PictureWords title={`Link “${name}”?`} takesFocus>
        {kind === 'computer'
          ? `It can then run anything on ${thisComputer()}, as you. You can turn that off later.`
          : 'It only runs what your computers ask for.'}
      </PictureWords>
      {note && <p className="mt-2 max-w-sm text-balance text-caption text-muted">{note}</p>}
      <div className="mt-6 flex gap-2">
        <Button className="w-40" disabled={isBusy} onClick={onCancel}>
          Cancel
        </Button>
        <Button className="w-40" variant="primary" busy={isBusy} loading={isBusy} onClick={onLink}>
          Link
        </Button>
      </div>
    </>
  );
}

function Linked({
  pc: { name, untold },
  onClose,
}: {
  pc: YourPcsAnswers['add'];
  onClose: () => void;
}) {
  const { getState } = useStoreApi();
  const dispatch = useStoreDispatch();
  const startChat = () => {
    onClose();
    const state = getState();
    if (state.settingsOpen) dispatch({ type: 'TOGGLE_SETTINGS' });
    dispatch({ type: 'START_CHAT', ...newDraft(state, 'chat') });
    dispatch({ type: 'SEED_COMPOSER', text: `Run the tests on ${name}` });
  };
  return (
    <>
      <PictureWords title={`${name} is linked`}>Ask for it in any chat.</PictureWords>
      {untold.length > 0 && (
        <p className="mt-2 max-w-sm text-balance text-caption text-muted">
          {listed(untold)} can’t be reached now and will see it later.
        </p>
      )}
      <Button variant="primary" autoFocus className="mt-6 w-48" onClick={startChat}>
        Try it
      </Button>
    </>
  );
}

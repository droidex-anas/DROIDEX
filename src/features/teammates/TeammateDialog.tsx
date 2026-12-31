import { useRef, useState, type ReactNode } from 'react';
import { randomLook, TEAMMATE_NAME, type Teammate } from '@droidex/protocol';
import AutonomySelector from '../../components/AutonomySelector';
import { BotAvatar } from '../../components/bots/BotAvatar';
import { LookChooser, NameField } from '../../components/bots/chat/LookChooser';
import { ModelIcon } from '../../components/ModelIcon';
import { Button } from '../../components/ui/Button';
import { Collapse } from '../../components/ui/Collapse';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { Select, SelectField } from '../../components/ui/Select';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
import { AddSkill } from './AddSkill';
import { removeTeammate, resetTeammate, saveTeammate } from './client';
import { Remembers } from './Remembers';
import { runsOn } from './TeammateModelChip';
import { TeammateModelPicker, useRunsModel } from './TeammateModelPicker';

type Ai = Teammate['ai'];

function newTeammate(): Teammate {
  return {
    id: crypto.randomUUID(),
    name: '',
    look: randomLook(),
    about: '',
    instructions: '',
    ai: { use: 'auto' },
    autonomy: 'high',
    answersTo: 'agent',
  };
}

/** Everything about one teammate, new or saved. Nothing changes until Save. */
export function TeammateDialog({
  teammate: saved,
  onClose,
}: {
  /** Left out, it makes a new one. */
  teammate?: Teammate;
  onClose: () => void;
}) {
  const dispatch = useStoreDispatch();
  const [initial] = useState(() => saved ?? newTeammate());
  const [teammate, setTeammate] = useState(initial);
  const [choosingLook, setChoosingLook] = useState(false);
  const [asking, setAsking] = useState<'reset' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const buildButton = useRef<HTMLButtonElement>(null);
  const change = (part: Partial<Teammate>) => {
    setTeammate((current) => ({ ...current, ...part }));
  };
  /** Its instructions name the skill, for any harness to follow. */
  const addSkill = (skillName: string) => {
    setTeammate((current) => ({
      ...current,
      instructions: `${current.instructions}\nUse the ${skillName} skill.`.trimStart(),
    }));
  };
  const name = teammate.name.trim();
  const badName = name !== '' && !TEAMMATE_NAME.test(name);

  const finish = async (work: Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work;
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };
  const save = async () => {
    await saveTeammate({ ...teammate, name });
    if (!saved) dispatch({ type: 'OPEN_TEAMMATES', teammateId: teammate.id });
  };

  // What it remembers saves as you leave the line, which it cannot once it is gone with the dialog.
  const close = () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    onClose();
  };

  return (
    <Dialog size="content" onClose={close} dismissible={!busy} aria-busy={busy}>
      <DialogTitle className="sr-only">
        {saved ? `${saved.name}’s settings` : 'New teammate'}
      </DialogTitle>
      <DialogBody className="flex flex-col gap-6">
        <div className="flex flex-col items-center pt-4">
          <BotAvatar look={teammate.look} mood="idle" size={96} badge={false} interactive />
          <NameField
            name={teammate.name}
            onName={(next) => {
              change({ name: next });
            }}
          />
          <p className={`mt-1 text-caption ${badName ? 'text-danger' : 'text-muted'}`}>
            {badName
              ? 'Letters, digits, - and _ only, so it can be tagged.'
              : `Tag it with @${name || 'name'} in any chat`}
          </p>
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={choosingLook}
            className="mt-1"
            onClick={() => {
              setChoosingLook(!choosingLook);
            }}
          >
            {choosingLook ? 'Hide looks' : 'Change look'}
          </Button>
          <div className="w-full">
            <Collapse open={choosingLook}>
              <LookChooser
                look={teammate.look}
                yours={[]}
                buildRef={buildButton}
                onLook={(look) => {
                  change({ look });
                }}
              />
            </Collapse>
          </div>
        </div>
        <Field label="What it is for" hint="Agents read this line to pick the right one.">
          <Input
            value={teammate.about}
            maxLength={200}
            placeholder="Finds real bugs before you merge."
            onChange={(event) => {
              change({ about: event.target.value });
            }}
          />
        </Field>
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="text-label text-secondary">Instructions</span>
            <AddSkill
              harness={teammate.ai.use === 'picked' ? teammate.ai.harness : undefined}
              onPick={addSkill}
            />
          </div>
          <textarea
            value={teammate.instructions}
            rows={8}
            maxLength={8192}
            aria-label="Instructions"
            placeholder="How it should do its work, in your own words."
            onChange={(event) => {
              change({ instructions: event.target.value });
            }}
            className="w-full resize-none rounded-md bg-field px-3 py-2 text-body text-primary placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
          />
        </div>
        <div className="flex flex-col gap-3">
          <ModelSetting
            ai={teammate.ai}
            onChange={(ai) => {
              change({ ai });
            }}
          />
          <Setting label="Autonomy">
            <AutonomySelector
              scope="teammate"
              value={teammate.autonomy}
              onSelect={(autonomy) => {
                change({ autonomy });
              }}
            />
          </Setting>
          <Setting label="Starts">
            <Select
              label="Starts"
              value={teammate.onPullRequest ? 'pull-request' : 'asked'}
              options={[
                { value: 'asked', label: 'When asked' },
                { value: 'pull-request', label: 'Also on new pull requests' },
              ]}
              onChange={(starts) => {
                change({ onPullRequest: starts === 'pull-request' || undefined });
              }}
            />
          </Setting>
          <Setting label="After it answers">
            <Select
              label="After it answers"
              value={teammate.answersTo}
              options={[
                { value: 'agent', label: 'The agent carries on' },
                { value: 'user', label: 'Wait for me' },
              ]}
              onChange={(answersTo) => {
                change({ answersTo });
              }}
            />
          </Setting>
        </div>
        {saved && (
          <div className="-mx-3">
            <Remembers teammate={saved} />
          </div>
        )}
        {error && (
          <p role="alert" className="text-body text-danger">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogActions>
        {saved && (
          <div className="mr-auto flex gap-1">
            <AskedButton
              label="Delete"
              sure="Delete it?"
              asking={asking === 'delete'}
              disabled={busy}
              onAsk={() => {
                setAsking('delete');
              }}
              onSure={() => void finish(removeTeammate(saved.id))}
            />
            {saved.preset && (
              <AskedButton
                label="Reset"
                sure="Reset it?"
                asking={asking === 'reset'}
                disabled={busy}
                onAsk={() => {
                  setAsking('reset');
                }}
                onSure={() => void finish(resetTeammate(saved.id))}
              />
            )}
          </div>
        )}
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={busy}
          disabled={busy || teammate === initial || name === '' || badName}
          onClick={() => void finish(save())}
        >
          {saved ? 'Save' : 'Add'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The first press asks, the second does it. */
function AskedButton({
  label,
  sure,
  asking,
  disabled,
  onAsk,
  onSure,
}: {
  label: string;
  sure: string;
  asking: boolean;
  disabled: boolean;
  onAsk: () => void;
  onSure: () => void;
}) {
  return (
    <Button
      variant={asking ? 'danger' : 'ghost'}
      disabled={disabled}
      onClick={asking ? onSure : onAsk}
    >
      {asking ? sure : label}
    </Button>
  );
}

function Setting({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-control-md items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-body text-primary">{label}</p>
        {hint && <p className="text-pretty text-caption text-muted">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/** Auto, or the one model it always runs on. */
function ModelSetting({ ai, onChange }: { ai: Ai; onChange: (ai: Ai) => void }) {
  const field = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const runs = useStoreSelector((state) => runsOn(state, ai), shallowEqual);
  const model = useRunsModel(runs);
  const auto = ai.use === 'auto';
  const name = auto ? 'Auto' : model.name;
  return (
    <Setting
      label="Model"
      hint={
        auto
          ? 'DROIDEX picks the best value for its work, or the one you name in your prompt.'
          : undefined
      }
    >
      <SelectField
        ref={field}
        label="Model"
        text={name}
        icon={auto ? undefined : <ModelIcon provider={PROVIDER_MARKS[runs.provider]} size={16} />}
        open={open}
        haspopup="dialog"
        onClick={() => {
          setOpen(!open);
        }}
      />
      <TeammateModelPicker
        ai={ai}
        runs={runs}
        open={open}
        anchorRef={field}
        placement="bottom-end"
        onPick={onChange}
        onClose={() => {
          setOpen(false);
        }}
      />
    </Setting>
  );
}

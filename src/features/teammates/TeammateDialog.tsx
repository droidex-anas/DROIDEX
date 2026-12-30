import { useRef, useState, type ReactNode } from 'react';
import { randomLook, TEAMMATE_NAME, type Teammate } from '@droidex/protocol';
import AutonomySelector from '../../components/AutonomySelector';
import { BotAvatar } from '../../components/bots/BotAvatar';
import { LookChooser, NameField } from '../../components/bots/chat/LookChooser';
import { SideChatHarnessPicker } from '../../components/sidechats/SideChatHarnessPicker';
import { Button } from '../../components/ui/Button';
import { Collapse } from '../../components/ui/Collapse';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { Select } from '../../components/ui/Select';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { newChatSettings, type SideChatHarness } from '../../lib/sideChats';
import { effectiveProvider } from '../providers/providerDraft';
import { AddSkill } from './AddSkill';
import { removeTeammate, resetTeammate, saveTeammate } from './client';

type Ai = Teammate['ai'];

function newTeammate(): Teammate {
  return {
    id: crypto.randomUUID(),
    name: '',
    look: randomLook(),
    about: '',
    instructions: '',
    ai: { use: 'same' },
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

  return (
    <Dialog size="content" onClose={onClose} dismissible={!busy} aria-busy={busy}>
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
          <AiSetting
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

function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-control-md items-center justify-between gap-4">
      <span className="text-body text-primary">{label}</span>
      {children}
    </div>
  );
}

/** Whose AI it thinks with. For "Pick one", which harness and model. */
function AiSetting({ ai, onChange }: { ai: Ai; onChange: (ai: Ai) => void }) {
  const { getState } = useStoreApi();
  const pick = ({ provider, modelId, reasoningEffort }: SideChatHarness) => {
    onChange({
      use: 'picked',
      harness: provider,
      ...(modelId ? { model: modelId } : {}),
      ...(reasoningEffort ? { effort: reasoningEffort } : {}),
    });
  };
  return (
    <Setting label="AI">
      <div className="flex min-w-0 items-center gap-2">
        {ai.use === 'picked' && (
          <SideChatHarnessPicker
            who="Teammate"
            settings={{
              provider: ai.harness,
              ...(ai.model ? { modelId: ai.model } : {}),
              ...(ai.effort ? { reasoningEffort: ai.effort } : {}),
            }}
            onChange={pick}
          />
        )}
        <Select
          label="AI"
          value={ai.use}
          options={[
            { value: 'same', label: 'Same as the chat' },
            { value: 'other', label: 'Another agent' },
            { value: 'picked', label: 'Pick one' },
          ]}
          onChange={(use) => {
            if (use !== 'picked') {
              onChange({ use });
              return;
            }
            const state = getState();
            const provider = effectiveProvider(state.draftProvider, state.providerStatuses);
            pick(newChatSettings(provider, state));
          }}
        />
      </div>
    </Setting>
  );
}

import { useId, useRef, useState, type ReactNode } from 'react';
import {
  newTeammate,
  renamedHello,
  TEAMMATE_INSTRUCTIONS_LIMIT,
  TEAMMATE_NAME,
  teammateId,
  type Teammate,
} from '@droidex/protocol';
import AutonomySelector from '../../components/AutonomySelector';
import { BotAvatar } from '../../components/bots/BotAvatar';
import { sameLook } from '../../components/bots/chat/curatedLooks';
import { LookChooser, NameField } from '../../components/bots/chat/LookChooser';
import { ModelIcon } from '../../components/ModelIcon';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { SelectField } from '../../components/ui/Select';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
import { AddSkill } from './AddSkill';
import { removeTeammate, resetTeammate, saveTeammate, useTeammates } from './client';
import { useRuns } from './TeammateModelChip';
import { TeammateModelPicker } from './TeammateModelPicker';
import { useWriteTo } from './useWriteTo';

type Ai = Teammate['ai'];

function sameAi(a: Ai, b: Ai): boolean {
  if (a.use !== b.use) return false;
  if (a.use === 'auto' || b.use === 'auto') return true;
  return (
    a.harness === b.harness &&
    a.droidProfile === b.droidProfile &&
    a.model === b.model &&
    a.effort === b.effort
  );
}

/** Whether the saved teammate already has everything Reset would bring back. */
function matchesPreset(saved: Teammate, preset: Teammate): boolean {
  return (
    saved.name === preset.name &&
    saved.about === preset.about &&
    saved.instructions === preset.instructions &&
    saved.hello === preset.hello &&
    saved.autonomy === preset.autonomy &&
    (saved.onPullRequest === true) === (preset.onPullRequest === true) &&
    sameAi(saved.ai, preset.ai) &&
    sameLook(saved.look, preset.look)
  );
}

/** Everything about one teammate, new or saved. Nothing changes until Save. */
export function TeammateDialog({
  teammate: saved,
  proposal,
  onAdded,
  onClose,
}: {
  /** Left out, it makes a new one. */
  teammate?: Teammate;
  /** One an agent proposed, to change before it is added the way its card adds it. */
  proposal?: { teammate: Teammate; label: string; add: (teammate: Teammate) => Promise<void> };
  /** After a new one is saved and on show. */
  onAdded?: (() => void) | undefined;
  onClose: () => void;
}) {
  const writeTo = useWriteTo();
  const team = useTeammates((all) => all.teammates);
  const [initial] = useState(() => saved ?? proposal?.teammate ?? newTeammate(team));
  const [teammate, setTeammate] = useState(initial);
  const [choosingLook, setChoosingLook] = useState(false);
  const [asking, setAsking] = useState<'reset' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const instructions = useId();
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
  // Only what is open in it ends, not what you wrote.
  useEscapeLayer(choosingLook || asking !== null, () => {
    if (busy) return;
    setChoosingLook(false);
    setAsking(null);
  });
  const preset = useTeammates(({ presets }) =>
    saved?.preset ? presets.find(({ id }) => id === saved.preset) : undefined,
  );
  const canReset = Boolean(saved && preset && !matchesPreset(saved, preset));
  const { name } = teammate;
  const badName = name !== '' && !TEAMMATE_NAME.test(name);

  const finish = async (work: Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await work;
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setAsking(null);
      setBusy(false);
    }
  };
  const save = async () => {
    // It introduces itself by the name it has now.
    const next = teammate.hello
      ? { ...teammate, hello: renamedHello(teammate.hello, initial.name, name) }
      : teammate;
    if (proposal) {
      await proposal.add(next);
      return;
    }
    const id = saved ? saved.id : teammateId(name);
    await saveTeammate({ ...next, id });
    if (saved) return;
    writeTo(id);
    onAdded?.();
  };

  return (
    <Dialog size="form" onClose={onClose} dismissible={!busy} aria-busy={busy}>
      <DialogTitle className="sr-only">
        {saved ? `${saved.name}’s settings` : 'New teammate'}
      </DialogTitle>
      {/* Room for the tallest hat, which would be cut. */}
      <DialogBody className="bot-form flex flex-col gap-6 pt-5">
        <div className="flex shrink-0 flex-col items-center">
          <BotAvatar look={teammate.look} mood="idle" size={88} badge={false} interactive />
          <NameField
            name={name}
            onName={(next) => {
              change({ name: next.trimStart().replace(/\s/g, '-') });
            }}
          />
          <p className={`mt-1 text-caption ${badName ? 'text-danger' : 'text-muted'}`}>
            {badName
              ? 'Use letters, digits, - or _.'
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
            {choosingLook ? 'Done' : 'Change look'}
          </Button>
        </div>
        {/* The looks take the place of the rest, which keeps its room. */}
        <div className="relative flex min-h-0 flex-col">
          <div className={cn('flex min-h-0 flex-col gap-6', choosingLook && 'invisible')}>
            <Field label="What it does" className="shrink-0">
              <Input
                value={teammate.about}
                maxLength={200}
                placeholder="Finds real bugs before you merge."
                onChange={(event) => {
                  change({ about: event.target.value });
                }}
              />
            </Field>
            <div className="flex min-h-32 flex-col gap-1">
              <div className="flex shrink-0 items-center justify-between">
                <label htmlFor={instructions} className="select-none text-label text-secondary">
                  Instructions
                </label>
                <AddSkill
                  harness={teammate.ai.use === 'picked' ? teammate.ai.harness : undefined}
                  onPick={addSkill}
                />
              </div>
              <textarea
                id={instructions}
                value={teammate.instructions}
                rows={8}
                maxLength={TEAMMATE_INSTRUCTIONS_LIMIT}
                placeholder="What it does and how. Say whether it works alone or leads a team."
                onChange={(event) => {
                  change({ instructions: event.target.value });
                }}
                className="min-h-0 w-full resize-none rounded-md bg-field px-3 py-2 text-body text-primary placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
              />
            </div>
            <div className="flex shrink-0 flex-col gap-2">
              <ModelSetting
                ai={teammate.ai}
                onChange={(ai) => {
                  change({ ai });
                }}
              />
              <Setting label="Access">
                <AutonomySelector
                  scope="teammate"
                  field={SelectField}
                  value={teammate.autonomy}
                  placement="bottom-end"
                  onSelect={(autonomy) => {
                    change({ autonomy });
                  }}
                />
              </Setting>
            </div>
          </div>
          {choosingLook && (
            <div className="cue-enter absolute inset-0 -mx-1.5 overflow-y-auto pl-1.5">
              <LookChooser
                look={teammate.look}
                yours={[]}
                onLook={(look) => {
                  change({ look });
                }}
              />
            </div>
          )}
        </div>
      </DialogBody>
      <DialogActions>
        {saved && asking ? (
          <Ask
            action={asking === 'delete' ? 'Delete' : 'Reset'}
            busy={busy}
            onKeep={() => {
              setAsking(null);
            }}
            onSure={() =>
              void finish(asking === 'delete' ? removeTeammate(saved.id) : resetTeammate(saved.id))
            }
          >
            {asking === 'delete'
              ? `Delete ${saved.name}? Its automations go too.`
              : 'Back to the original. Its conversation and what it remembers stay.'}
          </Ask>
        ) : (
          <>
            {error && (
              <p role="alert" className="-my-1 mr-auto line-clamp-2 text-body text-danger">
                {error}
              </p>
            )}
            {saved && !error && (
              <div className="-ml-3 mr-auto flex">
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setAsking('delete');
                  }}
                >
                  Delete
                </Button>
                {canReset && (
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setAsking('reset');
                    }}
                  >
                    Reset
                  </Button>
                )}
              </div>
            )}
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={busy || (!proposal && teammate === initial) || name === '' || badName}
              onClick={() => void finish(save())}
            >
              {saved ? 'Save' : (proposal?.label ?? 'Add')}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** In the place of the buttons, before something that cannot be taken back. */
function Ask({
  action,
  busy,
  onKeep,
  onSure,
  children,
}: {
  action: string;
  busy: boolean;
  onKeep: () => void;
  onSure: () => void;
  children: string;
}) {
  return (
    <>
      <p className="-my-1 mr-auto min-w-0 text-pretty text-body text-primary">{children}</p>
      <Button autoFocus variant="ghost" disabled={busy} onClick={onKeep}>
        Cancel
      </Button>
      <Button variant="danger" loading={busy} disabled={busy} onClick={onSure}>
        {action}
      </Button>
    </>
  );
}

function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-control-md items-center justify-between gap-4">
      <p className="text-body text-primary">{label}</p>
      {children}
    </div>
  );
}

/** Auto, or the one model it always runs on. */
function ModelSetting({ ai, onChange }: { ai: Ai; onChange: (ai: Ai) => void }) {
  const field = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { runs, settled, name, effort } = useRuns(ai);
  return (
    <Setting label="Model">
      <SelectField
        ref={field}
        label="Model"
        text={effort ? `${name} · ${effort}` : name}
        icon={
          settled ? <ModelIcon provider={PROVIDER_MARKS[runs.provider]} size={16} /> : undefined
        }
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

import { useState } from 'react';
import { Lock, Skill } from '@droidex/icons';
import type { ProviderKind, SkillCopy, SkillEntry, SkillPlace } from '@droidex/protocol';

import { ModelIcon } from '../../components/ModelIcon';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Collapse } from '../../components/ui/Collapse';
import { RowCaret } from '../../components/ui/Row';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { copiesIn, copyCount, harnessNames, isShared } from './skillList';
import type { SkillRequests } from './useSkills';

type SkillActions = Pick<SkillRequests, 'copying' | 'onSwitch' | 'onShare'>;

/** One skill. Its switch covers every harness that can leave it out; each one, and each copy, is under it. */
export function SkillRow({ skill, actions }: { skill: SkillEntry; actions: SkillActions }) {
  const [isOpen, setIsOpen] = useState(false);
  const switchable = skill.loads.filter(({ fixed }) => !fixed);
  const isOn = (switchable.length ? switchable : skill.loads).some(({ enabled }) => enabled);
  const off = skill.loads.filter(({ enabled }) => !enabled);
  const status = [
    copyCount(skill),
    skill.loads.length === 0 && 'No harness loads it',
    switchable.length === 0 && skill.loads.at(0)?.fixed,
    off.length > 0 &&
      (off.length === skill.loads.length
        ? 'Off'
        : `Off in ${harnessNames(off.map(({ harness }) => harness))}`),
  ].filter(Boolean);
  // Where the copies differ, the user picks one of them under the row.
  const toShare = skill.differs ? undefined : skill.copies[0];

  return (
    <div>
      <div className="group/row flex items-center gap-3 pr-4 transition-colors hover:bg-raised-hover">
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => {
            setIsOpen(!isOpen);
          }}
          className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left focus-visible:-outline-offset-2"
        >
          <Skill
            aria-hidden="true"
            className={cn(
              'size-icon-md shrink-0 text-muted transition-opacity',
              !isOn && 'opacity-50',
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  'truncate text-body-strong transition-colors',
                  isOn ? 'text-primary' : 'text-muted',
                )}
              >
                {skill.name}
              </span>
              <RowCaret open={isOpen} />
            </span>
            {skill.description && (
              <span
                className={cn(
                  'mt-0.5 block text-caption text-muted',
                  isOpen ? 'text-pretty' : 'truncate',
                )}
              >
                {skill.description}
              </span>
            )}
            {status.length > 0 && (
              <span className="mt-0.5 block text-pretty text-caption text-secondary">
                {status.join(' · ')}
              </span>
            )}
          </span>
        </button>
        {toShare && !isShared(skill) && (
          <span className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100">
            <ShareButton skill={skill} copy={toShare} actions={actions} />
          </span>
        )}
        <Loads skill={skill} />
        {switchable.length > 0 ? (
          <Switch
            label={`${skill.name} in ${harnessNames(switchable.map(({ harness }) => harness))}`}
            checked={isOn}
            onChange={(enabled) => {
              actions.onSwitch(
                skill.name,
                switchable.map(({ harness }) => harness),
                enabled,
              );
            }}
          />
        ) : (
          <span className="flex w-10 shrink-0 justify-center text-muted">
            {skill.loads.length > 0 && <Lock className="size-icon-sm" aria-hidden="true" />}
          </span>
        )}
      </div>
      <Collapse open={isOpen}>
        <Details skill={skill} actions={actions} />
      </Collapse>
    </div>
  );
}

/** The harnesses whose new chats get it. */
function Loads({ skill }: { skill: SkillEntry }) {
  const on = skill.loads.filter(({ enabled }) => enabled).map(({ harness }) => harness);
  if (on.length === 0) return null;
  return (
    <span
      role="img"
      aria-label={`Loaded by ${harnessNames(on)}`}
      title={harnessNames(on)}
      className="flex shrink-0 items-center gap-2 text-muted"
    >
      {on.map((harness) => (
        <ModelIcon key={harness} provider={PROVIDER_MARKS[harness]} size={14} />
      ))}
    </span>
  );
}

function ShareButton({
  skill,
  copy,
  actions,
}: {
  skill: SkillEntry;
  copy: SkillCopy;
  actions: SkillActions;
}) {
  const { path } = copy.places[0];
  return (
    <Button
      size="sm"
      variant="raised"
      loading={actions.copying === path}
      disabled={actions.copying !== undefined}
      aria-label={`Copy ${skill.name} to shared, from ${path}`}
      onClick={() => {
        actions.onShare(skill.name, path);
      }}
    >
      Copy to shared
    </Button>
  );
}

function Details({ skill, actions }: { skill: SkillEntry; actions: SkillActions }) {
  return (
    <div className="space-y-4 pb-4 pl-11 pr-4 pt-1">
      {skill.loads.length > 0 && (
        <div>
          <h3 className="text-label text-secondary">Loaded by</h3>
          {skill.loads.map(({ harness, enabled, fixed }) => (
            <div key={harness} className="flex min-h-control-md items-center gap-3 py-1">
              <span className="flex shrink-0 text-muted">
                <ModelIcon provider={PROVIDER_MARKS[harness]} size={14} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-body text-secondary">{PROVIDER_LABELS[harness]}</span>
                {(fixed ?? skill.copies.length > 1) && (
                  <span className="block text-pretty text-caption text-muted [overflow-wrap:anywhere]">
                    {[skill.copies.length > 1 && loadedFrom(skill, harness), fixed]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </span>
              {fixed ? (
                <span className="flex w-10 shrink-0 justify-center text-muted">
                  <Lock className="size-icon-sm" aria-hidden="true" />
                </span>
              ) : (
                <Switch
                  label={`${skill.name} in ${PROVIDER_LABELS[harness]}`}
                  checked={enabled}
                  onChange={(next) => {
                    actions.onSwitch(skill.name, [harness], next);
                  }}
                />
              )}
            </div>
          ))}
        </div>
      )}
      <div>
        <h3 className="text-label text-secondary">
          {skill.copies.length > 1 ? 'Copies' : 'Folder'}
        </h3>
        {skill.copies.map((copy) => (
          <CopyRow key={copy.places[0]?.path} skill={skill} copy={copy} actions={actions} />
        ))}
      </div>
    </div>
  );
}

/** Which copy a harness picks, which is what tells the user the one that wins. */
function loadedFrom(skill: SkillEntry, harness: ProviderKind): string {
  const loaded = copiesIn(skill, harness);
  if (loaded.length > 1) return `Loads ${String(loaded.length)} copies`;
  return `Loads ${loaded[0]?.places[0]?.path ?? ''}`;
}

function CopyRow({
  skill,
  copy,
  actions,
}: {
  skill: SkillEntry;
  copy: SkillCopy;
  actions: SkillActions;
}) {
  return (
    <div className="flex min-h-control-md items-center gap-3 py-1">
      <div className="min-w-0 flex-1">
        {copy.places.map((place) => (
          <p key={place.path} className="text-caption text-muted [overflow-wrap:anywhere]">
            <span className="text-secondary">{place.path}</span> · {placeName(place)}
          </p>
        ))}
        {copy.places.length > 1 && (
          <p className="text-caption text-muted">One skill, linked from each of these folders.</p>
        )}
        {copy.usedBy.length === 0 && skill.copies.length > 1 && (
          <p className="text-caption text-muted">No harness loads this copy.</p>
        )}
      </div>
      {skill.differs && !isShared(skill) && (
        <ShareButton skill={skill} copy={copy} actions={actions} />
      )}
    </div>
  );
}

function placeName({ scope, owner }: SkillPlace): string {
  if (scope === 'shared') return 'Shared';
  const whose = owner && PROVIDER_LABELS[owner];
  if (scope === 'project') return whose ? `This project, ${whose}` : 'This project';
  return whose ?? 'Your home folder';
}

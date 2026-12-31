import { useMemo, useRef, useState } from 'react';
import type { ProviderKind } from '@droidex/protocol';
import { Plus, Skill } from '@droidex/icons';
import { AddList } from '../../components/composer/AddList';
import { Button } from '../../components/ui/Button';
import { Popover } from '../../components/ui/Popover';
import { catalogRowText } from '../../lib/catalogRowText';
import { useSkills } from '../skills/useSkills';

interface Choice {
  /** The harness it always runs on, whose skills are then the only ones on offer. */
  harness?: ProviderKind;
  onPick: (skillName: string) => void;
}

/** Picks a skill for a teammate's instructions to name. */
export function AddSkill({ harness, onPick }: Choice) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
  };
  return (
    <>
      <Button
        ref={button}
        variant="ghost"
        size="sm"
        icon={Plus}
        aria-haspopup="dialog"
        aria-expanded={open}
        className="-mr-2.5"
        onClick={() => {
          setOpen(!open);
        }}
      >
        Skill
      </Button>
      <Popover
        open={open}
        onClose={close}
        anchorRef={button}
        label="Add a skill"
        placement="bottom-end"
        width={400}
      >
        <Choices harness={harness} onPick={onPick} close={close} />
      </Popover>
    </>
  );
}

/** Read only while the menu is open. */
function Choices({ harness, onPick, close }: Choice & { close: () => void }) {
  const { catalog, error } = useSkills(undefined);
  const skills = catalog?.skills;
  const groups = useMemo(
    () => [
      {
        label: 'Skills',
        rows: (skills ?? [])
          .filter(({ loads }) =>
            loads.some((load) => load.enabled && (!harness || load.harness === harness)),
          )
          .map((skill) => ({
            key: skill.name,
            ...catalogRowText(skill),
            search: `${skill.name} ${skill.description}`,
            icon: Skill,
            run: () => {
              onPick(skill.name);
            },
          })),
      },
    ],
    [skills, harness, onPick],
  );
  let note: string | undefined;
  if (!skills) note = error ?? 'Loading your skills…';
  return <AddList groups={groups} placeholder="Search skills" note={note} close={close} />;
}

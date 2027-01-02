import { useMemo } from 'react';
import { Chat } from '@droidex/icons';
import { automationTeammateId, type AutomationTarget } from '@droidex/protocol';
import { useTeammates } from '../teammates/client';
import { faceIcon } from '../teammates/TeammateFace';
import { EditorRow } from './ScheduleControls';
import { SelectMenu } from './SelectMenu';

/** Who does an automation's runs: a new chat on the model it names, or one of the teammates. */
export function DoneByRow({
  target,
  onChange,
}: {
  target: AutomationTarget;
  onChange: (target: AutomationTarget) => void;
}) {
  const teammates = useTeammates((all) => all.teammates);
  const options = useMemo(
    () => [
      { value: '', label: 'New chat', detail: 'On the model you choose', icon: Chat },
      ...teammates.map(({ id, name, about, look }) => ({
        value: id,
        label: name,
        detail: about,
        icon: faceIcon(look),
      })),
    ],
    [teammates],
  );
  return (
    <EditorRow label="Done by">
      <SelectMenu
        value={automationTeammateId(target) ?? ''}
        ariaLabel="Who does it"
        placeholder="Choose who"
        onChange={(id) => {
          onChange({ kind: 'new-session', ...(id && { teammateId: id }) });
        }}
        options={options}
      />
    </EditorRow>
  );
}

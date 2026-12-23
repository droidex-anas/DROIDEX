import { Notebook, Palette, X } from '@droidex/icons';
import { useOnboarding } from '../../../hooks/useOnboarding';
import { useAgentSetup } from '../../onboarding/useAgentSetup';
import { Button } from '../../ui/Button';
import { Row } from '../../ui/Row';
import { onTheTeam } from '../welcome/team';
import { openDialog, setMemory, type BotChatState } from './chatStore';
import { DelegationSettings } from './DelegationSettings';
import { SettingsGroup } from './SettingsGroup';
import { ThinksWith } from './ThinksWith';
import { useHome } from './useHome';

/** How the bot works for you: who it is, what it thinks with, and what it may use. */
export function CustomizeTab({ chat }: { chat: BotChatState }) {
  const { statuses } = useAgentSetup(useOnboarding());
  const team = onTheTeam(chat.delegation.logins, statuses);
  const home = useHome(chat.home, team);
  return (
    <div className="flex flex-col gap-5 pt-1">
      <SettingsGroup>
        <Row
          icon={<Palette />}
          label="Character"
          onClick={() => {
            openDialog('character');
          }}
        />
        <Row
          icon={<Notebook />}
          label="Instructions"
          onClick={() => {
            openDialog('instructions');
          }}
        />
      </SettingsGroup>
      <ThinksWith chat={chat} statuses={statuses} team={team} home={home} />
      <DelegationSettings chat={chat} statuses={statuses} team={team} home={home} />
      {chat.memory.length > 0 && <MemoryNotes memory={chat.memory} />}
    </div>
  );
}

/** What the bot wrote down about you, each yours to take back. */
function MemoryNotes({ memory }: { memory: string[] }) {
  return (
    <SettingsGroup title="Remembers">
      <ul>
        {memory.map((note, index) => (
          <li key={note} className="flex items-start gap-2 py-1 pl-3 pr-1.5">
            <span className="min-w-0 flex-1 break-words py-1 text-body text-primary">{note}</span>
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              aria-label={`Forget: ${note}`}
              onClick={() => {
                setMemory(memory.toSpliced(index, 1));
              }}
            />
          </li>
        ))}
      </ul>
    </SettingsGroup>
  );
}

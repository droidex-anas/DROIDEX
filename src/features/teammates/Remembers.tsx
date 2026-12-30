import { Brain } from '@droidex/icons';
import type { Teammate } from '@droidex/protocol';
import { NoteLine } from '../../components/bots/chat/NoteLine';
import { FoldedList } from '../../components/bots/chat/SettingsGroup';
import { editMemory, useMemory } from './client';

const LINE_LIMIT = 300;

/** What a teammate alone remembers, to correct or remove. */
export function Remembers({ teammate: { id, name } }: { teammate: Teammate }) {
  const lines = useMemory(id);
  return (
    <FoldedList
      icon={<Brain className="size-icon-md" />}
      label="Remembers"
      meta={lines && (lines.length === 0 ? 'Nothing yet' : String(lines.length))}
      note={
        lines?.length
          ? 'Only this teammate knows these. What you change here is saved at once.'
          : `Tell ${name} to remember something, and it is kept here for all its chats.`
      }
    >
      {lines?.map(({ id: lineId, text, where }) => (
        <li key={lineId} className="px-3">
          <NoteLine
            name={name}
            limit={LINE_LIMIT}
            text={text}
            where={where}
            onSave={(next) => editMemory(id, lineId, next)}
            onForget={() => void editMemory(id, lineId)}
          />
        </li>
      ))}
    </FoldedList>
  );
}

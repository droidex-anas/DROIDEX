import { useEffect } from 'react';
import { Folder, FolderOpen, Notebook, X } from '@droidex/icons';
import type { BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { compactPath, pathFileName } from '../../../lib/pathDisplay';
import { Switch } from '../../Switch';
import { Button } from '../../ui/Button';
import { Row } from '../../ui/Row';
import { BotGlyph } from '../BotGlyph';
import { lookOf, nameOf } from '../botView';
import { OpensMark } from '../kit/BotCard';
import { AccentPicker } from './AccentPicker';
import { attempt, saveDelegation } from './act';
import { openDialog } from './botUi';
import { DelegationSettings } from './DelegationSettings';
import { BotNotes } from './Notes';
import { Reminders } from './Reminders';
import { FoldedList, SettingsGroup } from './SettingsGroup';
import { ThinksWith } from './ThinksWith';

/** How the bot works for you: who it is, what it thinks with, and what it may use. */
export function CustomizeTab({ snapshot }: { snapshot: BotSnapshot }) {
  const { workspaces: folders, anyFolder } = snapshot.delegation;
  // Signing in somewhere and what your plans have left are only read when asked for.
  useEffect(() => {
    bot.refresh().catch(() => undefined);
  }, []);
  return (
    <div className="flex flex-col gap-6 pt-1">
      <SettingsGroup>
        <Row
          icon={<BotGlyph look={lookOf(snapshot)} />}
          label="Character"
          trailing={<OpensMark />}
          onClick={() => {
            openDialog('character');
          }}
        />
        <Row
          icon={<Notebook />}
          label="Instructions"
          trailing={<OpensMark />}
          onClick={() => {
            openDialog('instructions');
          }}
        />
      </SettingsGroup>
      <AccentPicker snapshot={snapshot} />
      <ThinksWith snapshot={snapshot} />
      <DelegationSettings snapshot={snapshot} />
      <Reminders snapshot={snapshot} />
      <BotNotes snapshot={snapshot} />
      <SettingsGroup>
        {folders.length > 0 && <Folders folders={folders} name={nameOf(snapshot)} />}
        {/* On unless you turn it off here. Then the card in the chat that asks for a folder is the way back. */}
        {anyFolder && (
          <Row
            icon={<FolderOpen />}
            label="Use new folders without asking"
            trailing={
              <Switch
                label="Use new folders without asking"
                checked
                onChange={() => {
                  void attempt(saveDelegation({ anyFolder: false }));
                }}
              />
            }
          />
        )}
      </SettingsGroup>
    </div>
  );
}

/** Where it has worked. The list grows by itself, so all there is to do here is take one back. */
function Folders({ folders, name }: { folders: string[]; name: string }) {
  return (
    <FoldedList
      icon={<Folder />}
      label="Folders"
      meta={folders.length}
      note={`Where ${name} works. Remove one and it stays out until you ask for it there.`}
    >
      {folders.map((folder) => (
        <li key={folder} className="flex items-center gap-1 pl-9 pr-1.5" title={folder}>
          <span className="min-w-0 flex-1 py-1.5">
            <span className="block truncate text-body text-primary">{pathFileName(folder)}</span>
            <span className="block truncate text-caption text-muted">{compactPath(folder)}</span>
          </span>
          <Button
            variant="ghost"
            size="sm"
            icon={X}
            aria-label={`Remove: ${folder}`}
            onClick={() => {
              void attempt(saveDelegation({ workspaces: folders.filter((one) => one !== folder) }));
            }}
          />
        </li>
      ))}
    </FoldedList>
  );
}

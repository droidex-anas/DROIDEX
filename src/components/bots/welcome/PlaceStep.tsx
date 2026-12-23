import { useState } from 'react';
import type { BotReaction } from '@droidex/protocol';
import { Check, Folder, FolderPlus } from '@droidex/icons';
import { pickDirectory } from '../../../lib/desktop';
import { workspaceName } from '../../../lib/workspaces';
import { Button } from '../../ui/Button';
import { BranchPicture } from './BranchPicture';
import { checkoutRoot } from './useCheckouts';

export const NOWHERE_LINE = 'That’s fine. We can talk, I just can’t start anything yet.';

/** The projects the bot may work in, and what working there looks like. */
export function PlaceStep({
  checkouts,
  workspaces,
  teamSize,
  feet,
  onWorkspaces,
  say,
}: {
  /** What the app already knows. */
  checkouts: string[];
  /** What the bot may use. */
  workspaces: string[];
  teamSize: number;
  feet: number;
  onWorkspaces: (workspaces: string[]) => void;
  say: (line: string, reaction?: BotReaction) => void;
}) {
  // Folders you choose here stay on offer when you take them back.
  const [offered, setOffered] = useState(workspaces);
  const folders = [...new Set([...checkouts, ...offered])];

  const choose = async () => {
    const folder = await pickDirectory();
    if (!folder) return;
    const root = await checkoutRoot(folder);
    if (!root) {
      say('That one isn’t in Git, so there’s nothing to branch off.', { kind: 'wince' });
      return;
    }
    setOffered([...offered, root]);
    if (!workspaces.includes(root)) onWorkspaces([...workspaces, root]);
    say(`Thanks. I’ll look around ${workspaceName(root)}.`, { kind: 'nod' });
  };

  const toggle = (folder: string) => {
    const left = workspaces.filter((other) => other !== folder);
    if (left.length < workspaces.length) {
      onWorkspaces(left);
      say(left.length > 0 ? `Okay, I’ll stay out of ${workspaceName(folder)}.` : NOWHERE_LINE);
      return;
    }
    onWorkspaces([...workspaces, folder]);
    say(`Thanks. I’ll look around ${workspaceName(folder)}.`, { kind: 'nod' });
  };

  return (
    <div className="h-full">
      <BranchPicture count={workspaces.length > 0 ? teamSize : 0} feet={feet} />
      <div
        role="group"
        aria-label="Projects"
        className="absolute inset-x-0 bottom-4 flex flex-wrap justify-center gap-2"
      >
        {folders.map((folder) => {
          const on = workspaces.includes(folder);
          return (
            <Button
              key={folder}
              shape="round"
              icon={on ? Check : Folder}
              aria-pressed={on}
              title={folder}
              labelClassName="max-w-40"
              onClick={() => {
                toggle(folder);
              }}
            >
              {workspaceName(folder)}
            </Button>
          );
        })}
        <Button
          variant="ghost"
          shape="round"
          icon={FolderPlus}
          onClick={() => {
            void choose();
          }}
        >
          Choose a folder
        </Button>
      </div>
    </div>
  );
}

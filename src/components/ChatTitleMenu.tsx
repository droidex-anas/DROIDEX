import { useEffect, useRef, useState } from 'react';
import { Archive, ChevronDown, GitFork, Link, Pencil } from '@droidex/icons';
import { MAX_CHAT_TITLE_LENGTH } from '../lib/chatMetadata';
import { Menu } from './ui/Menu';
import { TitleSweep } from './ui/TitleSweep';

export interface ChatTitleActions {
  onRename: (title: string) => void;
  // Absent while the chat cannot be forked (a mission, a turn in progress).
  onFork?: () => void;
  // Absent for a chat its harness gives no web address.
  onCopyLink?: () => void;
  onArchive: () => void;
}

// The chat's name as the header's one control: the title and a small chevron
// open the chat's actions, and Rename edits the title where it stands.
export function ChatTitleMenu({
  title,
  live,
  actions,
}: {
  title: string;
  live: boolean;
  actions: ChatTitleActions;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  // Enter and Escape settle the edit before the blur they cause can commit it.
  const settled = useRef(false);
  // Settled from the keyboard, focus goes back to the title it was opened from.
  const refocus = useRef(false);
  useEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    triggerRef.current?.focus();
  }, [renaming]);

  if (renaming) {
    const finish = (value?: string) => {
      settled.current = true;
      setRenaming(false);
      if (value !== undefined) actions.onRename(value);
    };
    return (
      <input
        autoFocus
        defaultValue={title}
        maxLength={MAX_CHAT_TITLE_LENGTH}
        aria-label={`Rename ${title}`}
        onFocus={(event) => {
          settled.current = false;
          event.currentTarget.select();
        }}
        onKeyDown={(event) => {
          // Enter that picks an input-method candidate is not the end of the title.
          if (event.nativeEvent.isComposing) return;
          if (event.key !== 'Enter' && event.key !== 'Escape') return;
          refocus.current = true;
          finish(event.key === 'Enter' ? event.currentTarget.value : undefined);
        }}
        onBlur={(event) => {
          if (!settled.current) finish(event.currentTarget.value);
        }}
        className="no-drag h-control-sm w-80 min-w-0 max-w-full rounded-sm bg-elevated px-2 text-body-strong text-primary"
      />
    );
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
        onClick={() => {
          setOpen((current) => !current);
        }}
        className="no-drag group -mx-2 flex h-control-sm min-w-0 items-center gap-1 rounded-md px-2 transition-colors hover:bg-elevated aria-expanded:bg-elevated"
      >
        <TitleSweep
          title={title}
          className={`block truncate text-body-strong ${live ? 'shimmer-text' : 'text-primary'}`}
        />
        <ChevronDown className="size-icon-sm shrink-0 text-muted transition-colors group-hover:text-secondary group-aria-expanded:text-secondary" />
      </button>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={triggerRef}
        label="Chat actions"
        placement="bottom-start"
        width={200}
      >
        <Menu.Item
          icon={Pencil}
          onSelect={() => {
            setRenaming(true);
          }}
        >
          Rename
        </Menu.Item>
        {actions.onFork && (
          <Menu.Item icon={GitFork} onSelect={actions.onFork}>
            Fork
          </Menu.Item>
        )}
        {actions.onCopyLink && (
          <Menu.Item icon={Link} onSelect={actions.onCopyLink}>
            Copy link
          </Menu.Item>
        )}
        <Menu.Divider />
        <Menu.Item icon={Archive} onSelect={actions.onArchive}>
          Archive
        </Menu.Item>
      </Menu>
    </>
  );
}

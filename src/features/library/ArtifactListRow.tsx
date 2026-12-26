import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Chat, ChatPlus, Ellipsis, Folder, Pin, PinOff, Trash } from '@droidex/icons';
import type { ArtifactRecord } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { rowFill } from '../../components/ui/Row';
import { Tooltip } from '../../components/ui/Tooltip';
import { cn } from '../../components/ui/cn';
import { artifactByline } from './artifactByline';
import { ArtifactThumb } from './ArtifactThumb';
import { formatRelativeTime } from './libraryFormat';

interface ArtifactListRowProps {
  artifact: ArtifactRecord;
  objectUrl: string | null;
  projectTitle?: string;
  /** What the middle column names: a project's own page lists chats, every other list projects. */
  place: 'project' | 'chat';
  onOpen: (artifact: ArtifactRecord) => void;
  onTogglePin: (artifact: ArtifactRecord) => void;
  onAddToChat: (artifact: ArtifactRecord) => void;
  onDelete: (artifact: ArtifactRecord) => void;
}

// One line per artifact, in columns: its picture and name, where it belongs,
// and when it last changed. Its actions keep their places at the end.
export function ArtifactListRow({
  artifact,
  objectUrl,
  projectTitle,
  place,
  onOpen,
  onTogglePin,
  onAddToChat,
  onDelete,
}: ArtifactListRowProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // The confirm replaces the row, so focus moves with it and comes back to the menu's button.
  const askToDelete = (asking: boolean) => {
    flushSync(() => {
      setConfirmDelete(asking);
    });
    (asking ? cancelRef : menuRef).current?.focus();
  };

  if (confirmDelete) {
    return (
      <div
        role="alertdialog"
        aria-label={`Delete ${artifact.title}`}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          askToDelete(false);
        }}
        className="flex h-12 items-center gap-2 rounded-md bg-elevated px-2"
      >
        <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
          Delete “{artifact.title}”?
        </span>
        <Button
          ref={cancelRef}
          variant="secondary"
          size="sm"
          onClick={() => {
            askToDelete(false);
          }}
        >
          Cancel
        </Button>
        <Button
          variant="danger"
          size="sm"
          onClick={() => {
            setConfirmDelete(false);
            onDelete(artifact);
          }}
        >
          Delete
        </Button>
      </div>
    );
  }

  const { details } = artifactByline(artifact, projectTitle);
  const placeName = place === 'project' ? projectTitle : artifact.threadTitle;
  const PlaceIcon = place === 'project' ? Folder : Chat;
  const pinLabel = artifact.pinned ? 'Unpin' : 'Pin to top';

  return (
    <div
      className={cn(
        'group flex h-12 items-center gap-1 pr-2 focus-within:before:bg-raised-hover',
        rowFill(false),
        menuOpen && 'before:bg-raised-hover',
        artifact.archived && 'opacity-65',
      )}
    >
      <button
        type="button"
        onClick={() => {
          onOpen(artifact);
        }}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 self-stretch rounded-md pl-2 text-left"
      >
        <ArtifactThumb artifact={artifact} objectUrl={objectUrl} className="bg-surface" />
        <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
          {artifact.title}
        </span>
        <span className="hidden w-48 shrink-0 items-center gap-2 text-body text-muted [@container(min-width:600px)]:flex">
          {placeName && (
            <>
              <PlaceIcon className="size-icon-sm shrink-0" aria-hidden="true" />
              <span className="truncate">{placeName}</span>
            </>
          )}
        </span>
        <Tooltip
          label={details}
          className="w-16 shrink-0 text-body tabular-nums text-muted [@container(min-width:600px)]:w-20"
        >
          <span>{artifact.archived ? 'Archived' : formatRelativeTime(artifact.updatedAt)}</span>
        </Tooltip>
      </button>
      <Tooltip
        label={pinLabel}
        // The menu pins too, so a narrow list gives the space to the name.
        className={cn(
          'shrink-0',
          !artifact.pinned && 'hidden [@container(min-width:600px)]:inline-flex',
        )}
      >
        <Button
          variant="ghost"
          size="sm"
          icon={artifact.pinned ? PinOff : Pin}
          aria-label={artifact.pinned ? `Unpin ${artifact.title}` : `Pin ${artifact.title}`}
          onClick={() => {
            onTogglePin(artifact);
          }}
          className={cn(
            'transition-opacity duration-quick',
            !artifact.pinned &&
              'can-hover:opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100',
          )}
        />
      </Tooltip>
      <Button
        ref={menuRef}
        variant="ghost"
        size="sm"
        icon={Ellipsis}
        aria-label={`More actions for ${artifact.title}`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => {
          setMenuOpen((open) => !open);
        }}
      />
      <Menu
        open={menuOpen}
        onClose={() => {
          setMenuOpen(false);
        }}
        anchorRef={menuRef}
        label={`Actions for ${artifact.title}`}
        width={200}
      >
        <Menu.Item
          icon={ChatPlus}
          onSelect={() => {
            onAddToChat(artifact);
          }}
        >
          Add to a new chat
        </Menu.Item>
        <Menu.Item
          icon={artifact.pinned ? PinOff : Pin}
          onSelect={() => {
            onTogglePin(artifact);
          }}
        >
          {pinLabel}
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item
          icon={Trash}
          danger
          onSelect={() => {
            askToDelete(true);
          }}
        >
          Delete…
        </Menu.Item>
      </Menu>
    </div>
  );
}

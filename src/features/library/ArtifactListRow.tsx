import { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ChatPlus, Pin, PinOff, Trash } from '@droidex/icons';
import type { ArtifactRecord } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { Button } from '../../components/ui/Button';
import { Tooltip } from '../../components/ui/Tooltip';
import { cn } from '../../components/ui/cn';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
import { artifactByline } from './artifactByline';
import { ARTIFACT_KIND_META, formatRelativeTime, listedKind } from './libraryFormat';

interface ArtifactListRowProps {
  artifact: ArtifactRecord;
  objectUrl: string | null;
  projectTitle?: string;
  onOpen: (artifact: ArtifactRecord) => void;
  onTogglePin: (artifact: ArtifactRecord) => void;
  onAddToChat: (artifact: ArtifactRecord) => void;
  onDelete: (artifact: ArtifactRecord) => void;
}

// One line per artifact: what it is, who made it in which chat, and when. The
// row's actions take the time's place on hover, so nothing shifts.
export function ArtifactListRow({
  artifact,
  objectUrl,
  projectTitle,
  onOpen,
  onTogglePin,
  onAddToChat,
  onDelete,
}: ArtifactListRowProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  // The confirm replaces the row, so focus moves with it and comes back to the trash button.
  const askToDelete = (asking: boolean) => {
    flushSync(() => {
      setConfirmDelete(asking);
    });
    (asking ? cancelRef : deleteRef).current?.focus();
  };
  const { author, provider, context, details } = artifactByline(artifact, projectTitle);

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
        className="flex h-control-lg items-center gap-2 rounded-lg bg-elevated px-3"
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

  return (
    <div
      className={cn(
        'group flex h-control-lg items-center gap-2 rounded-lg px-3 transition-colors hover:bg-elevated focus-within:bg-elevated',
        artifact.archived && 'opacity-65',
      )}
    >
      <Tooltip label={details} className="min-w-0 flex-1 self-stretch">
        <button
          type="button"
          onClick={() => {
            onOpen(artifact);
          }}
          className="flex h-full w-full min-w-0 cursor-pointer items-center gap-2.5 text-left"
        >
          <ArtifactGlyph artifact={artifact} objectUrl={objectUrl} />
          <span className="min-w-0 shrink truncate text-body-strong text-primary">
            {artifact.title}
          </span>
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-caption text-muted">
            {provider && <ModelIcon provider={PROVIDER_MARKS[provider]} size={13} />}
            <span className="shrink-0 text-secondary">{author}</span>
            {context && <span className="truncate">· {context}</span>}
          </span>
        </button>
      </Tooltip>
      <div className="relative flex w-24 shrink-0 justify-end">
        <span className="text-caption tabular-nums text-muted transition-opacity duration-quick group-focus-within:opacity-0 group-hover:opacity-0">
          {artifact.archived ? 'Archived' : formatRelativeTime(artifact.updatedAt)}
        </span>
        <div className="absolute inset-y-0 right-0 flex items-center opacity-0 transition-opacity duration-quick group-focus-within:opacity-100 group-hover:opacity-100">
          <Button
            variant="ghost"
            size="sm"
            icon={artifact.pinned ? PinOff : Pin}
            aria-label={artifact.pinned ? `Unpin ${artifact.title}` : `Pin ${artifact.title}`}
            onClick={() => {
              onTogglePin(artifact);
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            icon={ChatPlus}
            aria-label={`Add ${artifact.title} to chat`}
            onClick={() => {
              onAddToChat(artifact);
            }}
          />
          <Button
            ref={deleteRef}
            variant="ghost"
            size="sm"
            icon={Trash}
            aria-label={`Delete ${artifact.title}`}
            onClick={() => {
              askToDelete(true);
            }}
          />
        </div>
      </div>
    </div>
  );
}

function ArtifactGlyph({
  artifact,
  objectUrl,
}: {
  artifact: ArtifactRecord;
  objectUrl: string | null;
}) {
  const [failed, setFailed] = useState(false);
  if (artifact.kind === 'image' && objectUrl && !failed) {
    return (
      <img
        src={objectUrl}
        alt=""
        loading="lazy"
        onError={() => {
          setFailed(true);
        }}
        className="size-icon-md shrink-0 rounded-xs bg-surface object-cover"
      />
    );
  }
  const Icon = ARTIFACT_KIND_META[listedKind(artifact)].icon;
  return <Icon className="size-icon-md shrink-0 text-muted" aria-hidden="true" />;
}

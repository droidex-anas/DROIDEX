import { useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  ArchiveRestore,
  ChatPlus,
  Clock,
  Copy,
  Download,
  Ellipsis,
  Files,
  Pin,
  PinOff,
  Trash,
} from '@droidex/icons';
import type {
  ArtifactContentResponse,
  ArtifactRecord,
  ArtifactVersionRecord,
} from '@droidex/protocol';
import { DocPage, DocStatus } from '../../components/documents/DocPage';
import { namedAs, type DocCopy } from '../../components/documents/docSession';
import { Button } from '../../components/ui/Button';
import { Menu } from '../../components/ui/Menu';
import { PanelHeader } from '../../components/ui/PanelHeader';
import { Tooltip } from '../../components/ui/Tooltip';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { WindowBar } from '../../components/ui/WindowBar';
import { useStoreSelector } from '../../hooks/useStore';
import { copyText } from '../../lib/sessionClipboard';
import { toast } from '../../lib/toast';
import { viewRowLeadPx } from '../tabs/tabStrip';
import { ArtifactWayOut } from './ArtifactWayOut';
import { createLibraryArtifact, readLibraryArtifact } from './libraryClient';
import { libraryDocCopy } from './libraryDocSource';
import { formatRelativeTime, triggerDownload } from './libraryFormat';
import { reportFailure, useLibraryDoc } from './useLibraryDoc';
import { VersionHistory, versionMoment } from './VersionHistory';

/** Where the document stands: the Library's own page, over another view, or a tab beside a chat. */
export type DocFrame = 'library' | 'dialog' | 'pane';

export function DocStudioView({
  artifact,
  detail,
  frame,
  onBack,
  onUpdate,
  onDelete,
  onAddToChat,
  downloadUrl,
  paneControls,
}: {
  artifact: ArtifactRecord;
  detail: ArtifactContentResponse;
  frame: DocFrame;
  onBack: () => void;
  onUpdate: (patch: {
    id: string;
    pinned?: boolean;
    archived?: boolean;
    restoreVersion?: number;
  }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onAddToChat: (artifact: ArtifactRecord, content?: string) => void;
  downloadUrl: string | null;
  /** The pane's own controls, after the document's. */
  paneControls?: ReactNode;
}) {
  const { id } = artifact;
  const { session, doc, savedBefore, attachment } = useLibraryDoc(artifact, detail);
  const { title, text, theirs } = doc;
  const windowLead = useStoreSelector(viewRowLeadPx);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [earlier, setEarlier] = useState<{ version: ArtifactVersionRecord; copy: DocCopy } | null>(
    null,
  );
  // A conflict is settled on the page itself, so an older copy steps aside for it.
  const shownEarlier = theirs ? null : earlier;
  const showRequest = useRef(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEscapeLayer(confirmDelete, () => {
    setConfirmDelete(false);
  });

  const name = namedAs(title);

  const show = async (version: ArtifactVersionRecord) => {
    const request = ++showRequest.current;
    if (version.version === detail.version) {
      setEarlier(null);
      return;
    }
    const older = await readLibraryArtifact(id, version.version);
    if (older.truncated) throw new Error('This version is too large to show here.');
    if (request === showRequest.current) setEarlier({ version, copy: libraryDocCopy(older) });
  };

  const restore = async ({ version }: ArtifactVersionRecord) => {
    // What is on the page becomes a version of its own first.
    await savedBefore('restoring an older version');
    await onUpdate({ id, restoreVersion: version });
    await session.refresh();
    setEarlier(null);
  };

  const remove = async () => {
    await onDelete(id);
    session.discard();
    onBack();
  };

  const actions = (
    <>
      <DocStatus session={session} idle={formatRelativeTime(artifact.updatedAt)} />
      <Tooltip label="Add to chat" placement="bottom">
        <Button
          variant={frame === 'pane' ? 'ghost' : 'secondary'}
          size="sm"
          icon={ChatPlus}
          aria-label="Add to chat"
          onClick={() => {
            reportFailure(
              attachment().then((added) => {
                onAddToChat(...added);
              }),
            );
          }}
        >
          {frame === 'pane' ? undefined : 'Add to chat'}
        </Button>
      </Tooltip>
      <Tooltip label="More actions" placement="bottom" disabled={moreOpen}>
        <Button
          ref={moreRef}
          variant="ghost"
          size="sm"
          icon={Ellipsis}
          aria-label="Document actions"
          aria-expanded={moreOpen}
          onClick={() => {
            setMoreOpen((open) => !open);
          }}
        />
      </Tooltip>
      <Menu
        open={moreOpen}
        anchorRef={moreRef}
        label="Document actions"
        placement="bottom-end"
        width={220}
        onClose={() => {
          setMoreOpen(false);
        }}
      >
        <Menu.Item
          icon={artifact.pinned ? PinOff : Pin}
          onSelect={() => {
            reportFailure(onUpdate({ id, pinned: !artifact.pinned }));
          }}
        >
          {artifact.pinned ? 'Unpin' : 'Pin to top'}
        </Menu.Item>
        <Menu.Item
          icon={Files}
          onSelect={() => {
            reportFailure(
              createLibraryArtifact({
                title: `${name} copy`,
                kind: 'doc',
                content: text,
                tags: artifact.tags,
                projectId: artifact.projectId,
                projectTitle: artifact.projectTitle,
              }).then((copy) => {
                toast.success(`Saved “${copy.title}” to the Library.`);
              }),
            );
          }}
        >
          Duplicate
        </Menu.Item>
        <Menu.Item
          icon={Copy}
          onSelect={() => {
            copyText(text, 'Copied as Markdown.');
          }}
        >
          Copy as Markdown
        </Menu.Item>
        {downloadUrl && (
          <Menu.Item
            icon={Download}
            onSelect={() => {
              reportFailure(
                savedBefore('downloading it').then(() => {
                  triggerDownload(downloadUrl, `${name.replace(/\s+/g, '-')}.md`);
                }),
              );
            }}
          >
            Download
          </Menu.Item>
        )}
        <Menu.Item
          icon={Clock}
          onSelect={() => {
            setHistoryOpen(true);
          }}
        >
          Version history
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item
          icon={artifact.archived ? ArchiveRestore : Archive}
          onSelect={() => {
            reportFailure(onUpdate({ id, archived: !artifact.archived }));
          }}
        >
          {artifact.archived ? 'Restore from archive' : 'Archive'}
        </Menu.Item>
        <Menu.Item
          icon={Trash}
          danger
          onSelect={() => {
            setConfirmDelete(true);
          }}
        >
          Delete
        </Menu.Item>
      </Menu>
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg">
      <VersionHistory
        open={historyOpen}
        anchorRef={moreRef}
        versions={detail.versions}
        current={detail.version}
        shown={shownEarlier?.version.version ?? detail.version}
        onShow={(version) => {
          reportFailure(show(version));
        }}
        onClose={() => {
          setHistoryOpen(false);
        }}
      />
      {frame === 'pane' ? (
        <PanelHeader>
          {actions}
          {paneControls}
        </PanelHeader>
      ) : (
        <WindowBar lead={frame === 'library' ? windowLead : null}>
          <ArtifactWayOut overView={frame === 'dialog'} onBack={onBack} />
          <span className="min-w-0 flex-1 truncate text-body-strong text-primary">{name}</span>
          {actions}
        </WindowBar>
      )}

      {confirmDelete && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 bg-danger-soft px-3 py-2 text-body text-danger">
          <span className="min-w-0 break-words">Delete “{name}” permanently?</span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setConfirmDelete(false);
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                reportFailure(remove());
              }}
            >
              Delete
            </Button>
          </div>
        </div>
      )}

      {shownEarlier && (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 bg-elevated px-3 py-2"
        >
          <span className="text-body text-primary">{versionMoment(shownEarlier.version)}</span>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                showRequest.current += 1;
                setEarlier(null);
              }}
            >
              Back to current
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                reportFailure(restore(shownEarlier.version));
              }}
            >
              Restore
            </Button>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1">
        <DocPage session={session} titled earlier={shownEarlier?.copy} />
      </div>
    </div>
  );
}

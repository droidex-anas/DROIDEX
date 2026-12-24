import { useCallback, useEffect, useRef, useState } from 'react';
import { Dialog, DialogTitle } from '../../components/ui/Dialog';
import { bridge } from '../../lib/bridge';
import { toast } from '../../lib/toast';
import { ArtifactWorkspaceView } from './ArtifactWorkspaceView';
import { deleteLibraryArtifact, readLibraryArtifact, updateLibraryArtifact } from './libraryClient';
import { closeArtifact, type OpenedArtifact } from './openedArtifact';
import {
  removeStagedLibraryArtifact,
  stageLibraryArtifact,
  stageLibraryArtifactForNextDraft,
  updateStagedLibraryArtifact,
} from './stagedLibraryArtifacts';

/* An artifact opened over a chat or a Project. Closing it leaves the reader
   where they were, and asks first when a doc or sheet has unsaved edits. */
export function ArtifactViewerDialog({ opened }: { opened: OpenedArtifact }) {
  const { draftKey, onAddToChat, onUpdated } = opened;
  const [artifact, setArtifact] = useState(opened.artifact);
  const { id } = artifact;
  const close = () => {
    closeArtifact(opened);
  };
  // Until the artifact's view is ready there is nothing to ask about.
  const closeRef = useRef<() => void>(null);

  const refresh = useCallback(async () => {
    const { artifact: updated, content } = await readLibraryArtifact(id);
    setArtifact(updated);
    onUpdated?.(updated);
    return { artifact: updated, content };
  }, [id, onUpdated]);
  // It can be opened with an older copy, and an agent can save a newer one while it is open.
  useEffect(() => {
    const follow = () => {
      refresh().catch(() => undefined);
    };
    follow();
    return bridge.subscribe((event) => {
      if (event.type === 'library.changed') follow();
    });
  }, [refresh]);

  return (
    <Dialog
      size="full"
      onClose={() => {
        (closeRef.current ?? close)();
      }}
    >
      <DialogTitle className="sr-only">{artifact.title}</DialogTitle>
      <div className="-m-6 min-h-0 flex-1 overflow-hidden rounded-2xl bg-bg">
        <ArtifactWorkspaceView
          artifact={artifact}
          closeRef={closeRef}
          onBack={close}
          onUpdate={async (patch) => {
            await updateLibraryArtifact(patch);
            const saved = await refresh();
            if (draftKey) updateStagedLibraryArtifact(draftKey, saved);
          }}
          onDelete={async () => {
            await deleteLibraryArtifact(id);
            if (draftKey) removeStagedLibraryArtifact(draftKey, id);
          }}
          onAddToChat={(added, content) => {
            const item = { artifact: added, content };
            if (onAddToChat) void onAddToChat();
            else if (draftKey) stageLibraryArtifact(draftKey, item);
            else stageLibraryArtifactForNextDraft(item);
            close();
            toast.success(`Attached "${added.title}"`);
          }}
        />
      </div>
    </Dialog>
  );
}

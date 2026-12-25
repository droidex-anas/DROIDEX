import { useCallback, useEffect, useEffectEvent, useState } from 'react';
import type { ArtifactContentResponse } from '@droidex/protocol';
import { AgentPaneExpand } from '../../components/agents/AgentPaneExpand';
import { DocPageSkeleton } from '../../components/documents/DocPage';
import { PreviewProblem } from '../../components/files/PreviewStatus';
import { Button } from '../../components/ui/Button';
import { bridge } from '../../lib/bridge';
import { toast } from '../../lib/toast';
import { composerDraftKey } from '../composer-drafts/composerDrafts';
import { DocStudioView } from './DocStudioView';
import { deleteLibraryArtifact, readLibraryArtifact, updateLibraryArtifact } from './libraryClient';
import {
  refreshStagedLibraryArtifact,
  removeStagedLibraryArtifact,
  stageLibraryArtifact,
} from './stagedLibraryArtifacts';
import { useLibraryObjectUrl } from './useLibrary';

/** A Library doc in a tab beside its chat. */
export function LibraryDocPane({
  artifactId,
  appSessionId,
  title,
  expanded,
  onToggleExpanded,
  onRename,
  onClose,
}: {
  artifactId: string;
  appSessionId: string;
  title: string;
  expanded: boolean;
  onToggleExpanded: () => void;
  onRename: (title: string) => void;
  onClose: () => void;
}) {
  const draftKey = composerDraftKey(appSessionId, null);
  const objectUrl = useLibraryObjectUrl();
  const [detail, setDetail] = useState<ArtifactContentResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setDetail(await readLibraryArtifact(artifactId));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Try again in a moment.');
    }
  }, [artifactId]);
  useEffect(() => {
    void load();
    return bridge.subscribe((event) => {
      if (event.type === 'library.changed') void load();
    });
  }, [load]);

  const storedTitle = detail?.artifact.title;
  const rename = useEffectEvent(onRename);
  useEffect(() => {
    if (storedTitle) rename(storedTitle);
  }, [storedTitle]);

  if (!detail) {
    if (!error) return <DocPageSkeleton title={title} />;
    return (
      <PreviewProblem title="Could not open this doc" detail={error}>
        <Button size="sm" onClick={() => void load()}>
          Try again
        </Button>
      </PreviewProblem>
    );
  }
  if (detail.truncated)
    return (
      <PreviewProblem title="This doc is too large to open here" detail="Open it in the Library." />
    );

  return (
    <DocStudioView
      artifact={detail.artifact}
      detail={detail}
      frame="pane"
      paneControls={<AgentPaneExpand expanded={expanded} onToggle={onToggleExpanded} />}
      onBack={onClose}
      onUpdate={async (patch) => {
        await updateLibraryArtifact(patch);
        const saved = await readLibraryArtifact(artifactId);
        setDetail(saved);
        refreshStagedLibraryArtifact(saved);
      }}
      onDelete={async (id) => {
        await deleteLibraryArtifact(id);
        if (draftKey) removeStagedLibraryArtifact(draftKey, id);
        toast.success('Doc deleted');
      }}
      onAddToChat={(artifact, content) => {
        if (draftKey) stageLibraryArtifact(draftKey, { artifact, content });
        toast.success(`Attached “${artifact.title}”`);
      }}
      downloadUrl={objectUrl(artifactId, { download: true })}
    />
  );
}

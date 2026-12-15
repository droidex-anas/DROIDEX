import { useCallback, useEffect, useState } from 'react';
import type { ArtifactContentResponse, ArtifactRecord } from '@droidex/protocol';
import { MessageBody } from '../../components/MessageBody';
import { Button } from '../../components/ui/Button';
import {
  buildLibraryObjectUrl,
  loadBridgeHttpInfo,
  readLibraryArtifact,
} from '../library/libraryClient';
import { readProjectFile } from './projectCommands';
import { useProjectRead } from './useProjectRead';

const BODY = 'min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-3 text-body';
// HANDOFF.md opens "# T1 handoff"; the panel's title names the task already.
const HANDOFF_HEADING = /^# T[1-9][0-9]? handoff[^\S\n]*\n+/;

/** A worker's handoff, read as the lead reads it. */
export function HandoffView({
  projectId,
  version,
  path,
}: {
  projectId: string;
  version: number;
  /** Inside the Project folder, such as tasks/T1/workers/W1/HANDOFF.md. */
  path: string;
}) {
  const read = useCallback((id: string) => readProjectFile(id, path), [path]);
  const file = useProjectRead(projectId, version, read);
  if (file.error && !file.value)
    return (
      <ReadFailure message={`Couldn't read the handoff: ${file.error}`} onRetry={file.retry} />
    );
  if (!file.value) return <p className={`${BODY} text-muted`}>Opening the handoff…</p>;
  return (
    <div data-testid="project-handoff" className={BODY}>
      <MessageBody text={file.value.content.replace(HANDOFF_HEADING, '')} live={false} />
    </div>
  );
}

/** A Library artifact the Project made, previewed in the panel. */
export function ArtifactView({ artifact }: { artifact: ArtifactRecord }) {
  const [read, setRead] = useState<{
    content?: ArtifactContentResponse;
    image?: string | null;
    error?: string;
  }>({});
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    const load =
      artifact.kind === 'image'
        ? loadBridgeHttpInfo().then((info) => ({ image: buildLibraryObjectUrl(info, artifact.id) }))
        : readLibraryArtifact(artifact.id).then((content) => ({ content }));
    load.then(
      (value) => {
        if (current) setRead(value);
      },
      (error: unknown) => {
        if (current) setRead({ error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [artifact.id, artifact.kind, attempt]);

  if (read.error)
    return (
      <ReadFailure
        message={`Couldn't open ${artifact.title}: ${read.error}`}
        onRetry={() => {
          setAttempt((count) => count + 1);
        }}
      />
    );
  if (read.image)
    return (
      <div className={BODY}>
        <img src={read.image} alt={artifact.title} className="max-w-full rounded-md" />
      </div>
    );
  if (read.image === null)
    return (
      <div className={BODY}>
        <p className="text-muted">Image preview isn&apos;t available in this browser.</p>
        {artifact.previewText && <MessageBody text={artifact.previewText} live={false} />}
      </div>
    );
  if (read.content)
    return (
      <div data-testid="project-artifact" className={BODY}>
        <MessageBody text={read.content.content ?? artifact.previewText} live={false} />
      </div>
    );
  return <p className={`${BODY} text-muted`}>Opening {artifact.title}…</p>;
}

function ReadFailure({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2 px-4 pt-3 text-body text-danger">
      <span className="break-words">{message}</span>
      <Button size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import type { ArtifactContentResponse, ArtifactRecord } from '@droidex/protocol';
import { MessageBody } from '../../components/MessageBody';
import { Button } from '../../components/ui/Button';
import type { DiffFile } from '../../types/vcs';
import {
  buildLibraryObjectUrl,
  loadBridgeHttpInfo,
  readLibraryArtifact,
} from '../library/libraryClient';
import {
  handoffBody,
  handoffItems,
  handoffProse,
  handoffText,
  handoffWhen,
  parseHandoff,
  type HandoffKey,
} from './handoffFile';
import { PanelSection, PanelText } from './PanelSection';
import { readProjectFile } from './projectCommands';
import { useProjectRead } from './useProjectRead';
import { useWorkerCheckout, type OwnCheckout } from './useWorkerCheckout';
import { ChangedFileRow } from './WorkerChanges';

const BODY = 'min-h-0 flex-1 overflow-y-auto px-4 pb-4 pt-3 text-body';

/* The handoff's fields in the order a reader wants them. Its status is in the
   worker's header and when it was written goes under the title. */
const HANDOFF_SECTIONS: { key: HandoffKey; title: string }[] = [
  { key: 'summary', title: 'Summary' },
  { key: 'question', title: 'Question' },
  { key: 'check', title: 'How it was checked' },
  { key: 'changed', title: 'Files changed' },
  { key: 'decisions', title: 'Decisions' },
  { key: 'tried and dropped', title: 'Tried and dropped' },
  { key: 'left', title: 'Left to do' },
  { key: 'gotchas', title: 'Gotchas' },
];

/** A worker's handoff, its fields as short sections. */
export function HandoffView({
  projectId,
  version,
  path,
  checkout: own,
  onOpenFile,
}: {
  projectId: string;
  version: number;
  /** Inside the Project folder, such as tasks/T1/workers/W1/HANDOFF.md. */
  path: string;
  /** The worker's own checkout, which gives the files it lists their line counts. */
  checkout: OwnCheckout | undefined;
  onOpenFile: (path: string) => void;
}) {
  const read = useCallback((id: string) => readProjectFile(id, path), [path]);
  const file = useProjectRead(projectId, version, read);
  const checkout = useWorkerCheckout(own);
  if (file.error && !file.value)
    return (
      <ReadFailure message={`Couldn't read the handoff: ${file.error}`} onRetry={file.retry} />
    );
  if (!file.value) return <p className={`${BODY} text-muted`}>Opening the handoff…</p>;
  const handoff = parseHandoff(file.value.content);
  const when = handoff && handoffWhen(handoff);
  return (
    <div data-testid="project-handoff" className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
      {when && <PanelText muted>Updated {when}</PanelText>}
      {handoff ? (
        HANDOFF_SECTIONS.map(({ key, title }) => {
          const value = handoffText(handoff, key);
          if (!value) return null;
          return (
            <PanelSection key={key} title={title}>
              <HandoffField
                value={value}
                files={key === 'changed' ? checkout.files : undefined}
                onOpenFile={onOpenFile}
              />
            </PanelSection>
          );
        })
      ) : (
        // A file the worker wrote by hand still reads line by line.
        <PanelText>{handoffBody(file.value.content)}</PanelText>
      )}
    </div>
  );
}

/**
 * A field's prose, or its list one item a line. In the files the handoff lists, a path
 * reads as a file row, with its line counts and diff when the checkout changed it.
 */
function HandoffField({
  value,
  files,
  onOpenFile,
}: {
  value: string;
  files?: DiffFile[];
  onOpenFile: (path: string) => void;
}) {
  const items = handoffItems(value) ?? (files ? [value] : undefined);
  if (!items) return <PanelText>{handoffProse(value)}</PanelText>;
  return (
    <ul className="flex flex-col">
      {items.map((item, index) => {
        // Workers often write a path as code.
        const path = item.replace(/^`([^`]+)`$/, '$1');
        const changed = files?.find((file) => file.path === path);
        return (
          <li key={index}>
            {files && (changed || path !== item || !/\s/.test(path)) ? (
              <ChangedFileRow
                file={changed ?? { path }}
                onOpen={
                  changed
                    ? () => {
                        onOpenFile(path);
                      }
                    : undefined
                }
              />
            ) : (
              <PanelText>{handoffProse(item)}</PanelText>
            )}
          </li>
        );
      })}
    </ul>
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

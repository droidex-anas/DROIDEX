import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowLeft, Books, Chat, Check, Search } from '@droidex/icons';
import type { ArtifactRecord } from '@droidex/protocol';
import { ArtifactRowsSkeleton } from '../../features/library/ArtifactRowsSkeleton';
import { ArtifactThumb } from '../../features/library/ArtifactThumb';
import { untitledExt } from '../../features/library/artifactFilename';
import { verifyLibraryAttachmentsForSubmit } from '../../features/library/libraryClient';
import { ARTIFACT_KIND_META, formatRelativeTime } from '../../features/library/libraryFormat';
import {
  stageLibraryArtifacts,
  toLibraryAttachmentRefs,
  useStagedLibraryArtifacts,
} from '../../features/library/stagedLibraryArtifacts';
import { useLibraryObjectUrl } from '../../features/library/useLibrary';
import { toast } from '../../lib/toast';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Kbd } from '../ui/Kbd';
import { Picker, usePicker } from '../ui/Picker';
import { SegmentedControl } from '../ui/SegmentedControl';
import { cn } from '../ui/cn';
import { useAttachableArtifacts, type LibraryScope } from './useAttachableArtifacts';

interface LibraryAttachPickerProps {
  /** The draft the files join. The picker is remounted when another chat takes the composer. */
  draftKey: string;
  appSessionId: string | null;
  workspaceCwd?: string | null;
  onBack: () => void;
  close: () => void;
  /** Whether the menu is still open; a closed one goes on running while it fades out. */
  isOpen: () => boolean;
}

const NONE_PICKED: ReadonlyMap<string, ArtifactRecord> = new Map();

/** Which of the files can no longer be read, with why. */
async function findMissing(
  artifacts: readonly ArtifactRecord[],
): Promise<ReadonlyMap<string, string>> {
  const check = await verifyLibraryAttachmentsForSubmit(
    toLibraryAttachmentRefs(artifacts.map((artifact) => ({ artifact }))),
  );
  return check.ok ? new Map() : check.missingById;
}

function PickMark({ picked }: { picked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-icon-md shrink-0 items-center justify-center rounded-full transition-colors duration-quick',
        picked ? 'bg-accent text-bg' : 'bg-text/10',
      )}
    >
      {picked && <Check className="size-3" />}
    </span>
  );
}

// One file on one line, in the Library page's columns: its picture and name,
// the chat it came from, its time, and whether it is picked.
function AttachRow({
  index,
  artifact,
  imageUrl,
  picked,
  staged,
  onToggle,
}: {
  index: number;
  artifact: ArtifactRecord;
  imageUrl: string | null;
  picked: boolean;
  /** Already in the draft, so it cannot be picked again. */
  staged: boolean;
  onToggle: () => void;
}) {
  const type =
    untitledExt(artifact) || (artifact.ext ? '' : ` ${ARTIFACT_KIND_META[artifact.kind].label}`);
  return (
    <Picker.Option
      index={index}
      aria-selected={picked || staged}
      disabled={staged}
      onSelect={onToggle}
      className="gap-3"
    >
      <ArtifactThumb artifact={artifact} objectUrl={imageUrl} className="bg-text/5" />
      <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
        {artifact.title}
        {type && <span className="text-muted">{type}</span>}
      </span>
      <span className="flex w-32 shrink-0 items-center gap-2 text-body text-muted [@container(min-width:560px)]:w-52">
        {artifact.threadTitle && (
          <>
            <Chat className="size-icon-sm shrink-0" aria-hidden="true" />
            <span className="truncate">{artifact.threadTitle}</span>
          </>
        )}
      </span>
      <span className="hidden w-16 shrink-0 text-body tabular-nums text-muted [@container(min-width:560px)]:block">
        {staged ? 'Attached' : formatRelativeTime(artifact.updatedAt)}
      </span>
      <PickMark picked={picked || staged} />
    </Picker.Option>
  );
}

/**
 * The composer's Library: files to attach to the draft, one or several at a
 * time. Attaching puts them in the draft and closes; nothing is sent.
 */
export default function LibraryAttachPicker({
  draftKey,
  appSessionId,
  workspaceCwd = null,
  onBack,
  close,
  isOpen,
}: LibraryAttachPickerProps) {
  const staged = useStagedLibraryArtifacts(draftKey);
  const stagedIds = useMemo(() => new Set(staged.map(({ artifact }) => artifact.id)), [staged]);
  const [scope, setScope] = useState<LibraryScope>('project');
  const [query, setQuery] = useState('');
  const [picks, setPicks] = useState(NONE_PICKED);
  const [attaching, setAttaching] = useState(false);
  const { rows, projectName, waiting, failed, retry } = useAttachableArtifacts({
    appSessionId,
    cwd: workspaceCwd,
    scope,
    query,
  });
  const objectUrl = useLibraryObjectUrl();
  const searchRef = useRef<HTMLInputElement>(null);
  const keys = useMemo(() => rows.map((item) => item.id), [rows]);
  const picker = usePicker(rows.length, 0, keys);

  // The user can close the menu, or another chat take the composer, while the
  // files are being checked.
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const toggle = (artifact: ArtifactRecord) => {
    if (stagedIds.has(artifact.id)) return;
    setPicks((current) => {
      const next = new Map(current);
      if (!next.delete(artifact.id)) next.set(artifact.id, artifact);
      return next;
    });
  };

  const showScope = (next: LibraryScope) => {
    setScope(next);
    picker.restart();
  };

  const attach = async (artifacts: readonly ArtifactRecord[]) => {
    if (attaching || artifacts.length === 0) return;
    setAttaching(true);
    try {
      const missing = await findMissing(artifacts);
      if (!mountedRef.current || !isOpen()) return;
      if (missing.size === 1) toast.error([...missing.values()][0]);
      if (missing.size > 1) {
        toast.error(`${String(missing.size)} files are no longer on disk, so they were left out.`);
      }
      const found = artifacts.filter((artifact) => !missing.has(artifact.id));
      if (found.length === 0) return;
      stageLibraryArtifacts(
        draftKey,
        found.map((artifact) => ({ artifact, version: artifact.currentVersion })),
      );
      close();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not check these files.');
    } finally {
      if (mountedRef.current) setAttaching(false);
    }
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const highlighted = rows.at(picker.active);
    if (event.key === 'Backspace' && !query && !event.repeat) {
      event.preventDefault();
      onBack();
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (picks.size > 0) void attach([...picks.values()]);
      else if (highlighted && !stagedIds.has(highlighted.id)) void attach([highlighted]);
    } else if (event.key === 'Enter' || (event.key === ' ' && !query)) {
      event.preventDefault();
      if (highlighted) toggle(highlighted);
    }
  };

  let instead: ReactNode = null;
  if (failed !== null) {
    instead = (
      <EmptyState
        icon={Books}
        title="Could not load the Library"
        description={failed}
        className="h-full justify-center"
      >
        <Button variant="raised" size="sm" onClick={retry}>
          Retry
        </Button>
      </EmptyState>
    );
  } else if (rows.length === 0 && waiting) {
    instead = <ArtifactRowsSkeleton label="Loading files" rowClassName="h-11 px-2" />;
  } else if (rows.length === 0) {
    const searched = query.trim();
    const place = scope === 'project' ? (projectName ?? 'this project') : 'the Library';
    instead = (
      <EmptyState
        icon={searched ? Search : Books}
        title={searched ? `Nothing matches “${searched}”` : 'No files yet'}
        description={
          searched
            ? `No file in ${place} has these words.`
            : `Files saved in ${place} will appear here.`
        }
        className="h-full justify-center"
      >
        {scope === 'project' && (
          <Button
            variant="raised"
            size="sm"
            onClick={() => {
              showScope('recent');
              searchRef.current?.focus();
            }}
          >
            {searched ? 'Search the whole Library' : 'Show recent files'}
          </Button>
        )}
      </EmptyState>
    );
  }

  return (
    <Picker state={picker}>
      <Picker.Search
        ref={searchRef}
        value={query}
        aria-label="Search Library artifacts"
        placeholder={scope === 'project' ? 'Search this project’s files…' : 'Search the Library…'}
        leading={
          // The width of a row's picture, so the search lines up with the names.
          <span className="mr-1 flex w-8 shrink-0 justify-center">
            <Button
              variant="ghost"
              size="sm"
              icon={ArrowLeft}
              aria-label="Back to the add menu"
              onClick={onBack}
            />
          </span>
        }
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        onKeyDown={onSearchKeyDown}
      >
        <div
          // A click on the switch leaves the search ready to type in; the arrows keep it.
          onClick={(event) => {
            if (event.detail > 0) searchRef.current?.focus();
          }}
        >
          <SegmentedControl<LibraryScope>
            label="Library scope"
            value={scope}
            onChange={showScope}
            options={[
              { value: 'project', label: 'This project' },
              { value: 'recent', label: 'Recent' },
            ]}
          />
        </div>
      </Picker.Search>

      <Picker.List
        label="Library artifacts"
        aria-multiselectable="true"
        className="basis-80 overscroll-contain [container-type:inline-size]"
      >
        {instead ??
          rows.map((artifact, index) => (
            <AttachRow
              key={artifact.id}
              index={index}
              artifact={artifact}
              imageUrl={
                artifact.kind === 'image'
                  ? objectUrl(artifact.id, { version: artifact.currentVersion })
                  : null
              }
              picked={picks.has(artifact.id)}
              staged={stagedIds.has(artifact.id)}
              onToggle={() => {
                toggle(artifact);
              }}
            />
          ))}
      </Picker.List>

      <Picker.Footer className="flex items-center justify-between gap-3 py-2 pl-3.5 pr-2">
        <div className="flex min-w-0 items-center gap-1.5 text-caption text-muted">
          {picks.size > 0 ? (
            <>
              <span role="status" className="tabular-nums">
                {picks.size} selected
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setPicks(NONE_PICKED);
                  searchRef.current?.focus();
                }}
              >
                Clear
              </Button>
            </>
          ) : (
            <>
              <Kbd>↩</Kbd>
              <span className="mr-2">Attach</span>
              <Kbd>⇧↩</Kbd>
              <span>Select several</span>
            </>
          )}
        </div>
        <Button
          variant="primary"
          size="sm"
          busy={attaching}
          disabled={picks.size === 0}
          onClick={() => {
            void attach([...picks.values()]);
          }}
        >
          {picks.size > 1 ? `Attach ${String(picks.size)}` : 'Attach'}
        </Button>
      </Picker.Footer>
    </Picker>
  );
}

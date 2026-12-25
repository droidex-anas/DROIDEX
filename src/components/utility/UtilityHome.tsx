import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowUp, Globe, Search } from '@droidex/icons';
import type { AgentProcess, SessionSummary } from '@droidex/protocol';
import { processKey } from '../../features/background/backgroundActivity';
import { ProcessRow } from '../../features/background/ProcessRow';
import { useReviewDiff } from '../../hooks/useReviewDiff';
import { useSessionWorkingDirectory } from '../../hooks/useSessionWorkingDirectory';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { openBrowser } from '../../lib/commands';
import { listFiles } from '../../lib/desktop';
import { openReviewAt } from '../../lib/reviewFocus';
import type { UtilityTool } from '../../lib/utilityPanel';
import { safeBrowserUrl } from '../browser/browserUrlSafety';
import { SEARCH_URL } from '../browser/browserViewport';
import { matchFiles } from '../composer/menuItems';
import { ChangedFileRow } from '../environment/ChangedFileRow';
import { FileTypeIcon } from '../FileTypeIcon';
import PaletteRow from '../PaletteRow';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { SectionHeader } from '../ui/SectionHeader';
import { usePaletteNavigation } from '../usePaletteNavigation';
import { UtilityToolGrid } from './UtilityToolPicker';

const MAX_ROWS = 5;
const NO_PROCESSES: AgentProcess[] = [];

/* What the pane opens with before any tool: a field that goes to a page or a
   file, the tools above it, and under it what this chat has running and what it
   has changed. The pane's height alone places the field, so nothing moves when
   the lists below it load. */
export function UtilityHome({
  tools,
  onOpenTool,
}: {
  tools: UtilityTool[];
  onOpenTool: (tool: UtilityTool) => void;
}) {
  const session = useStoreSelector((state) =>
    state.activeAppSessionId ? (state.sessions[state.activeAppSessionId] ?? null) : null,
  );
  if (!session) return null;
  return (
    <SessionHome
      key={session.appSessionId}
      session={session}
      tools={tools}
      onOpenTool={onOpenTool}
    />
  );
}

function SessionHome({
  session,
  tools,
  onOpenTool,
}: {
  session: SessionSummary;
  tools: UtilityTool[];
  onOpenTool: (tool: UtilityTool) => void;
}) {
  const dispatch = useStoreDispatch();
  const cwd = useSessionWorkingDirectory(session);
  const [query, setQuery] = useState('');
  const { appSessionId } = session;

  const openPage = (url: string) => {
    dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'browser', appSessionId });
    openBrowser({ appSessionId, url });
  };
  return (
    <div className="h-full overflow-y-auto pl-2 pr-0.5">
      <div className="mx-auto flex h-full max-w-md flex-col">
        <div className="flex min-h-fit shrink-0 basis-2/5 flex-col justify-end px-3 pb-2 pt-4">
          <UtilityToolGrid tools={tools} onSelect={onOpenTool} />
        </div>
        <GoTo
          cwd={cwd}
          query={query}
          onQueryChange={setQuery}
          onOpenPage={openPage}
          onOpenFile={(filePath) => {
            dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'files', appSessionId, filePath });
          }}
        />
        <div className="min-h-0 flex-1">
          {query.trim() === '' && (
            <div className="pb-4 pt-2">
              <Running
                appSessionId={appSessionId}
                onOpenPage={openPage}
                onOpenAll={() => {
                  onOpenTool('background');
                }}
              />
              <Changes appSessionId={appSessionId} cwd={cwd} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type Destination = { file: string } | { url: string; label: string };

const destinationKey = (to: Destination) => ('file' in to ? `file:${to.file}` : 'page');

function GoTo({
  cwd,
  query,
  onQueryChange,
  onOpenPage,
  onOpenFile,
}: {
  cwd: string;
  query: string;
  onQueryChange: (query: string) => void;
  onOpenPage: (url: string) => void;
  onOpenFile: (path: string) => void;
}) {
  const [listing, setListing] = useState<{ cwd: string; files: string[] } | null>(null);
  const list = useCallback(() => {
    if (!cwd) return;
    void listFiles(cwd).then((files) => {
      setListing({ cwd, files });
    });
  }, [cwd]);
  useEffect(list, [list]);
  const typed = query.trim();
  // A file's name can read as an address (`notes.md`), so files lead.
  const destinations = useMemo<Destination[]>(() => {
    if (!typed) return [];
    const files = listing?.cwd === cwd ? matchFiles(typed, listing.files).slice(0, MAX_ROWS) : [];
    const url = safeBrowserUrl(typed, window.location.origin);
    const label = url.startsWith(SEARCH_URL) ? `Search the web for “${typed}”` : `Open ${typed}`;
    return [...files.map((file) => ({ file })), { url, label }];
  }, [typed, listing, cwd]);
  const open = (to: Destination) => {
    if ('file' in to) onOpenFile(to.file);
    else onOpenPage(to.url);
  };
  const { selected, selectedRowRef, setSelected, handleKeyDown } = usePaletteNavigation({
    query,
    entries: destinations,
    keyOf: destinationKey,
    onEnter: open,
    onClose: () => {
      onQueryChange('');
    },
  });

  return (
    <>
      <div className="px-3">
        <Input
          variant="composer"
          value={query}
          onChange={(event) => {
            onQueryChange(event.target.value);
          }}
          onFocus={list}
          onKeyDown={handleKeyDown}
          leading={<Search className="mr-3 size-icon-md" />}
          actions={
            <Button
              variant="primary"
              shape="round"
              motion="opacity"
              icon={ArrowUp}
              aria-label="Open"
              disabled={destinations.length === 0}
              onClick={() => {
                open(destinations[selected]);
              }}
            />
          }
          placeholder="Enter an address or a file name"
          aria-label="Open an address or a file"
          spellCheck={false}
        />
      </div>
      {destinations.length > 0 && (
        <div className="px-1 pb-4 pt-2">
          {destinations.map((to, index) => (
            <PaletteRow
              key={destinationKey(to)}
              rowRef={index === selected ? selectedRowRef : undefined}
              icon={
                'file' in to ? (
                  <FileTypeIcon filename={to.file} className="size-icon-md" />
                ) : (
                  <Globe className="size-icon-md" />
                )
              }
              label={'file' in to ? to.file : to.label}
              selected={index === selected}
              onHover={() => {
                setSelected(index);
              }}
              onSelect={() => {
                open(to);
              }}
            />
          ))}
        </div>
      )}
    </>
  );
}

function Section({
  title,
  viewAllLabel,
  onViewAll,
  children,
}: {
  title: string;
  viewAllLabel: string;
  onViewAll: () => void;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <SectionHeader
        inset
        title={title}
        action={
          <Button
            variant="ghost"
            size="sm"
            className="-mr-2.5"
            aria-label={viewAllLabel}
            onClick={onViewAll}
          >
            View all
          </Button>
        }
      />
      {children}
    </section>
  );
}

// The commands this chat left running. One that serves a port opens as a page;
// the rest open the Background tab, which can also stop them.
function Running({
  appSessionId,
  onOpenPage,
  onOpenAll,
}: {
  appSessionId: string;
  onOpenPage: (url: string) => void;
  onOpenAll: () => void;
}) {
  const processes = useStoreSelector((state) => state.agentProcesses[appSessionId] ?? NO_PROCESSES);
  if (processes.length === 0) return null;
  return (
    <Section title="Running" viewAllLabel="View all background processes" onViewAll={onOpenAll}>
      {processes.slice(0, MAX_ROWS).map((process) => (
        <ProcessRow
          key={processKey(process)}
          process={process}
          onOpenPort={(port) => {
            onOpenPage(`http://localhost:${String(port)}`);
          }}
          onOpen={onOpenAll}
        />
      ))}
    </Section>
  );
}

// The same changes the context panel counts: everything since the base branch.
function Changes({ appSessionId, cwd }: { appSessionId: string; cwd: string }) {
  const dispatch = useStoreDispatch();
  const { files } = useReviewDiff(cwd, 'worktree', true, { appSessionId });
  if (files.length === 0) return null;
  return (
    <Section
      title="Changes"
      viewAllLabel="View all changes"
      onViewAll={() => {
        dispatch({ type: 'OPEN_REVIEW_AT', scope: 'worktree' });
      }}
    >
      {files.slice(0, MAX_ROWS).map((file) => (
        <ChangedFileRow
          key={file.path}
          file={file}
          cwd={cwd}
          onSelect={(path) => {
            dispatch(openReviewAt(path, undefined, 'worktree'));
          }}
        />
      ))}
    </Section>
  );
}

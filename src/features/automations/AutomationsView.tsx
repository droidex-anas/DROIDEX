import { Automation as AutomationMark, Chat, Plus, Search } from '@droidex/icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { WorkspaceScope } from '../../lib/workspaces';
import { useDocumentVisible } from '../../hooks/useDocumentVisible';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { toast } from '../../lib/toast';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Field';
import { Page, PageHeader } from '../../components/ui/Page';
import {
  automationTeammateId,
  type ModelInfo,
  type ReasoningEffort,
  type SessionSummary,
  type Teammate,
  type Automation,
  type AutomationSnapshot,
} from '@droidex/protocol';
import { AutomationDialog } from '../teammates/AutomationDialog';
import { useTeammates } from '../teammates/client';
import { AutomationEditorPane } from './AutomationEditorPane';
import { AutomationList } from './AutomationList';
import type { AutomationEditorRequest } from '../../hooks/useStore';
import { AUTOMATION_SUGGESTIONS, type AutomationSuggestion } from './suggestions';
import {
  deleteAutomation,
  requestAutomationSnapshot,
  runAutomationNow,
  setAutomationEnabled,
  showAutomationError,
  useAutomationSnapshot,
} from './client';
import {
  defaultAutomationDraft,
  editAutomationState,
  latestRunsByAutomation,
  resolveAutomationModelDefaults,
} from './schedule';
import type { AutomationDraft, AutomationEditorState } from './types';
import { Card } from '../../components/ui/Card';
import { SectionHeader } from '../../components/ui/SectionHeader';

interface AutomationsViewProps {
  workspaceScopes: readonly WorkspaceScope[];
  workspaceScopesReady: boolean;
  currentWorkspaceCwd: string | null;
  models: ModelInfo[];
  sessions: Partial<Record<string, SessionSummary>>;
  defaultModelId?: string | null;
  defaultReasoningEffort?: ReasoningEffort | null;
  onChatWithDroidex: () => void;
  onOpenSession: (appSessionId: string) => void;
  editorRequest: AutomationEditorRequest | null;
  onEditorRequestHandled: (requestId: number) => void;
}

type Filter = 'all' | 'prompts' | 'active' | 'paused';
const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'prompts', label: 'Scheduled prompts' },
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
];

export function AutomationsView({
  workspaceScopes,
  workspaceScopesReady,
  currentWorkspaceCwd,
  models,
  sessions,
  defaultModelId,
  defaultReasoningEffort,
  onChatWithDroidex,
  onOpenSession,
  editorRequest,
  onEditorRequestHandled,
}: AutomationsViewProps) {
  const snapshot = useAutomationSnapshot();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [editor, setEditor] = useState<AutomationEditorState | null>(null);
  // A teammate's has the dialog it has on the teammate's page.
  const [itsOwn, setItsOwn] = useState<{ automation: Automation; teammate: Teammate } | null>(null);
  const teammates = useTeammates((all) => all.teammates);
  const teammatesLoaded = useTeammates((all) => all.loaded);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [followManualRunId, setFollowManualRunId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const pageScrollRef = useRef<HTMLDivElement>(null);
  const { phone } = useViewportLayout();
  const documentVisible = useDocumentVisible();

  useEffect(() => {
    requestAutomationSnapshot();
  }, []);

  // Only live runs show second-level elapsed time; idle rows change at most once
  // a minute, so the idle tick stays cheap instead of re-rendering the list twice
  // a minute for nothing.
  useEffect(() => {
    if (!documentVisible) return;
    setNow(Date.now());
    const active = snapshot.activeRunCount > 0;
    const timer = window.setInterval(
      () => {
        setNow(Date.now());
      },
      active ? 1_000 : 60_000,
    );
    return () => {
      window.clearInterval(timer);
    };
  }, [documentVisible, snapshot.activeRunCount]);

  useEffect(() => {
    if (!pendingDeleteId) return;
    const timer = window.setTimeout(() => {
      setPendingDeleteId(null);
    }, 4_000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [pendingDeleteId]);

  const defaultWorkspaceCwd = useMemo(() => {
    if (!currentWorkspaceCwd) return null;
    return (
      workspaceScopes.find((scope) => scope.executionCwds.includes(currentWorkspaceCwd))?.cwd ??
      currentWorkspaceCwd
    );
  }, [currentWorkspaceCwd, workspaceScopes]);
  const modelDefaults = useMemo(
    () => resolveAutomationModelDefaults(models, defaultModelId, defaultReasoningEffort),
    [defaultModelId, defaultReasoningEffort, models],
  );
  const latestRuns = useMemo(() => latestRunsByAutomation(snapshot.runs), [snapshot.runs]);

  const editAutomation = useCallback(
    (automation: Automation) => {
      const id = automationTeammateId(automation.target);
      const teammate = teammates.find((one) => one.id === id);
      if (teammate) setItsOwn({ automation, teammate });
      else setEditor(editAutomationState(automation, modelDefaults));
    },
    [teammates, modelDefaults],
  );

  // A proposal card can send the user here to edit one automation; the snapshot
  // may still be in flight when this mounts, so the request stays pending until
  // its automation appears (route changes clear it).
  useEffect(() => {
    if (!editorRequest || !teammatesLoaded) return;
    const automation = snapshot.automations.find(
      (candidate) => candidate.id === editorRequest.automationId,
    );
    if (!automation) return;
    editAutomation(automation);
    onEditorRequestHandled(editorRequest.requestId);
  }, [
    editorRequest,
    editAutomation,
    teammatesLoaded,
    onEditorRequestHandled,
    snapshot.automations,
  ]);

  useEffect(() => {
    if (!followManualRunId) return;
    const run = snapshot.runs.find((candidate) => candidate.id === followManualRunId);
    if (!run) return;
    if (run.appSessionId) {
      setFollowManualRunId(null);
      onOpenSession(run.appSessionId);
      return;
    }
    if (run.status === 'failed') {
      setFollowManualRunId(null);
      toast.error(run.error ?? 'The automation could not start.');
    }
  }, [followManualRunId, onOpenSession, snapshot.runs]);

  const visible = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return snapshot.automations.filter((automation) => {
      if (filter === 'active' && !automation.enabled) return false;
      if (filter === 'paused' && automation.enabled) return false;
      if (filter === 'prompts' && automation.target.kind !== 'existing-session') return false;
      if (!normalizedQuery) return true;
      return `${automation.title}\n${automation.prompt}\n${automation.workspaceCwd ?? ''}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [filter, query, snapshot.automations]);

  const loadingSnapshot = isSnapshotLoading(snapshot);

  const createDraft = (patch?: Partial<AutomationDraft>) => {
    setEditor({
      opening: crypto.randomUUID(),
      mode: 'create',
      draft: {
        ...defaultAutomationDraft(
          defaultWorkspaceCwd,
          modelDefaults.modelId,
          modelDefaults.reasoningEffort,
        ),
        ...patch,
      },
      pastedTexts: [],
    });
  };

  const deleteRow = async (automation: Automation) => {
    if (pendingDeleteId !== automation.id) {
      setPendingDeleteId(automation.id);
      return;
    }
    try {
      await deleteAutomation(automation.id);
      setPendingDeleteId(null);
      if (editor?.mode === 'edit' && editor.automation.id === automation.id) setEditor(null);
      toast.success('Automation deleted.');
    } catch (error) {
      showAutomationError(error);
    }
  };

  const statusSummary = [
    snapshot.activeRunCount ? `${String(snapshot.activeRunCount)} running` : '',
    snapshot.queuedRunCount ? `${String(snapshot.queuedRunCount)} queued` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div
      data-testid="automations-workspace"
      className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden bg-bg text-primary"
    >
      <Page measure="wide" scrollRef={pageScrollRef}>
        <PageHeader
          title={
            <>
              Automations
              {statusSummary && (
                <Badge tone="neutral" className="tabular-nums">
                  {statusSummary}
                </Badge>
              )}
            </>
          }
          description={
            <>
              Schedule tasks and automations to run through DROIDEX on the model, workspace, and
              timezone you choose.
              <div className="mt-2 flex items-center gap-2 text-caption text-muted">
                {/* The title, and the badge beside it, hide on a phone; the summary stays here. */}
                {statusSummary && (
                  <span className="hidden tabular-nums text-secondary phone:inline">
                    {statusSummary} ·
                  </span>
                )}
                <span
                  className={`size-1.5 shrink-0 rounded-full ${
                    snapshot.scheduler.ready ? 'bg-accent/70' : 'bg-muted/35'
                  }`}
                />
                <span className="tabular-nums">
                  {schedulerStatus(snapshot.scheduler.nextWakeAt, snapshot.scheduler.ready)}
                </span>
              </div>
            </>
          }
          actions={
            <>
              <Button variant="secondary" icon={Chat} onClick={onChatWithDroidex}>
                Chat with DROIDEX
              </Button>
              <Button
                variant="primary"
                icon={Plus}
                onClick={() => {
                  createDraft();
                }}
              >
                Create automation
              </Button>
            </>
          }
        />

        {loadingSnapshot ? (
          <div
            role="status"
            aria-label="Loading automations"
            className="skeleton-delayed space-y-4"
          >
            <div className="skeleton-block h-control-md w-full rounded-lg" aria-hidden="true" />
            <div className="space-y-2 pt-2">
              {(['44%', '56%', '38%'] as const).map((width, index) => (
                <div
                  key={index}
                  className="flex h-20 items-center gap-3 rounded-lg bg-surface px-4"
                >
                  <div
                    className="skeleton-block size-control-md shrink-0 rounded-lg"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="skeleton-block h-3.5" style={{ width }} aria-hidden="true" />
                    <div className="skeleton-block h-2.5 w-40" aria-hidden="true" />
                  </div>
                  <div
                    className="skeleton-block h-5 w-10 shrink-0 rounded-full"
                    aria-hidden="true"
                  />
                </div>
              ))}
            </div>
            <p className="skeleton-slow-note text-caption text-muted">Loading automations…</p>
          </div>
        ) : (
          <>
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 size-icon-sm -translate-y-1/2 text-muted"
              />
              <Input
                value={query}
                aria-label="Search automations"
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
                placeholder="Search automations"
                className="pl-8"
              />
            </div>

            {/* One scrolling row on a phone rather than a lone chip on a second line. */}
            <div
              className={`flex items-center gap-1 ${
                phone
                  ? 'scroll-fade-x -mx-4 mt-4 overflow-x-auto overscroll-x-contain px-4 py-1'
                  : 'mt-5 flex-wrap'
              }`}
              aria-label="Filter automations"
            >
              {FILTERS.map(({ value, label }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => {
                    setFilter(value);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-label transition-colors ${
                    filter === value
                      ? 'bg-elevated text-primary'
                      : 'text-muted hover:bg-elevated/50 hover:text-primary'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {visible.length > 0 && (
              <AutomationList
                scrollRef={pageScrollRef}
                automations={visible}
                latestRuns={latestRuns}
                models={models}
                sessions={sessions}
                now={now}
                pendingDeleteId={pendingDeleteId}
                onEdit={editAutomation}
                onToggle={(automation, enabled) =>
                  void setAutomationEnabled(automation.id, enabled).catch(showAutomationError)
                }
                onRun={(automation) => {
                  void runAutomationNow(automation.id)
                    .then((runId) => {
                      setFollowManualRunId(runId);
                      toast.success('Starting automation…');
                    })
                    .catch((error: unknown) => {
                      setFollowManualRunId(null);
                      showAutomationError(error);
                    });
                }}
                onOpenSession={onOpenSession}
                onDelete={(automation) => void deleteRow(automation)}
              />
            )}

            {visible.length === 0 && snapshot.automations.length > 0 && (
              <div className="py-12 text-center text-pretty text-body text-muted">
                No automations match this view.
              </div>
            )}

            {snapshot.automations.length === 0 && (
              <p className="mt-8 text-body text-muted">
                To continue an existing conversation later, choose Schedule prompt beside its Send
                button.
              </p>
            )}

            {snapshot.automations.length === 0 && (
              <SuggestionList
                onPick={(draft) => {
                  createDraft(draft);
                }}
              />
            )}
          </>
        )}
      </Page>

      <AutomationEditorPane
        editor={editor}
        onEditor={setEditor}
        workspaceScopes={workspaceScopes}
        workspaceScopesReady={workspaceScopesReady}
      />
      {itsOwn && (
        <AutomationDialog
          {...itsOwn}
          onClose={() => {
            setItsOwn(null);
          }}
        />
      )}
    </div>
  );
}

// The snapshot arrives over the bridge: until the scheduler reports ready and
// has listed what it holds, there is nothing to search, filter, or suggest.
function isSnapshotLoading(snapshot: AutomationSnapshot): boolean {
  return !snapshot.scheduler.ready && snapshot.automations.length === 0;
}

function SuggestionList({ onPick }: { onPick: (draft: AutomationSuggestion['draft']) => void }) {
  return (
    <section className="mt-8">
      <SectionHeader title="Suggestions" />
      <Card>
        {AUTOMATION_SUGGESTIONS.map((suggestion) => (
          <button
            key={suggestion.title}
            type="button"
            onClick={() => {
              onPick(suggestion.draft);
            }}
            className="group flex w-full items-start gap-3 px-4 py-4 text-left transition-colors hover:bg-elevated dark:hover:bg-elevated/45"
          >
            <span className="mt-0.5 flex size-control-md items-center justify-center rounded-lg bg-bg text-muted transition-colors group-hover:text-primary">
              <AutomationMark className="size-icon-md" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="text-body-strong text-primary">{suggestion.title}</span>
              <span className="mt-1 block text-pretty text-body text-muted">
                {suggestion.detail}
              </span>
            </span>
            <Plus className="mt-1 size-icon-md text-muted/65 transition-colors group-hover:text-primary" />
          </button>
        ))}
      </Card>
    </section>
  );
}

function schedulerStatus(nextWakeAt: number | null, ready: boolean): string {
  if (!ready) return 'Scheduler reconnecting';
  if (nextWakeAt === null) return 'Scheduler active · no upcoming runs';
  return `Scheduler active · next wake ${new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    day: 'numeric',
  }).format(nextWakeAt)}`;
}

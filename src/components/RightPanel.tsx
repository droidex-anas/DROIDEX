import { useState } from 'react';
import {
  shallowEqualExcept,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../hooks/useStore';
import { useSessionLive } from '../hooks/useSessionLive';
import { sameSessionExceptTelemetry } from '../lib/sessions';
import { useGitEnvironment } from '../hooks/useGitEnvironment';
import { useSessionWorkingDirectory } from '../hooks/useSessionWorkingDirectory';
import { usePullRequest } from '../hooks/usePullRequest';
import { useGithubSetup } from '../hooks/useGithubSetup';
import { sessionModelDisplay } from '../features/providers/sessionModelDisplay';
import { PROVIDER_MARKS } from '../features/providers/providerIdentity';
import { ChevronRight, FileText } from '@droidex/icons';
import {
  ModelIcon,
  DroidProxyMark,
  isDroidProxyModel,
  resolveModelProvider,
  shortModelName,
} from './ModelIcon';
import { SubagentsSection } from './SubagentsPanel';
import { useOpenAgent } from './agents/useOpenAgent';
import { useAgentRows } from './agents/useAgentRows';
import { Row } from './ui/Row';
import { SectionHeader } from './ui/SectionHeader';
import { EnvironmentSection } from './environment/EnvironmentSection';
import type { DiffStatMode } from '../types/vcs';
import { diffModeToReviewScope } from '../lib/reviewScopes';
import { hasUltraColor } from '../lib/reasoningEffort';
import { uiSizePx } from '../lib/theme';
import { Card } from './ui/Card';
import { PanelHeader } from './ui/PanelHeader';
import { useViewportLayout } from '../hooks/useViewportLayout';

function selectRightPanelState(current: AppState) {
  const activeSession = current.activeAppSessionId
    ? current.sessions[current.activeAppSessionId]
    : null;
  return {
    activeSession,
    models: current.models,
    providerStatuses: current.providerStatuses,
    sessionSpecs: current.sessionSpecs,
  };
}

type RightPanelState = ReturnType<typeof selectRightPanelState>;

const equalRightPanelState = shallowEqualExcept<RightPanelState, 'activeSession'>(
  'activeSession',
  sameSessionExceptTelemetry,
);

export default function RightPanel() {
  const dispatch = useStoreDispatch();
  const iconSize = useStoreSelector((current) => uiSizePx('icon-md', current.theme.spacing));
  const openAgent = useOpenAgent();
  const state = useStoreSelector(selectRightPanelState, equalRightPanelState);
  const activeSession = state.activeSession;
  const cwd = useSessionWorkingDirectory(activeSession);
  // On a phone the panel is the body of a Context sheet, which names and scrolls it.
  const { phone } = useViewportLayout();

  const [diffMode, setDiffMode] = useState<DiffStatMode>('worktree');
  const git = useGitEnvironment(cwd, diffMode);
  const isGitHub = !!git.env?.isGitHub;
  const githubSetup = useGithubSetup(isGitHub, git.env?.repoRoot ?? cwd);
  const pr = usePullRequest(cwd, git.env?.branch ?? null, {
    enabled: isGitHub && githubSetup.isReady,
    appSessionId: activeSession?.appSessionId,
  });

  const sessionSpecsById: Partial<typeof state.sessionSpecs> = state.sessionSpecs;
  const activeSpec = activeSession ? sessionSpecsById[activeSession.appSessionId] : undefined;
  const specTitle = activeSpec?.title.trim() ?? '';

  // Authoritative "is the model generating right now" signal — respects the
  // backend `streaming` flag and terminal phases, so the spinner stops on reply.
  const working = useSessionLive(activeSession?.appSessionId ?? null);

  const activeAppSessionId = activeSession?.appSessionId;
  const agentRows = useAgentRows(activeAppSessionId);
  const agentsWorking = agentRows.some((row) => row.status === 'running');

  const { modelInfo, modelLabel, reasoningEffort, ultracode } = sessionModelDisplay(
    activeSession,
    state,
  );

  // Folderless chats have no git environment to load — the panel skips the
  // Environment section so nothing spins forever. Subagents and spec
  // deliberately stay: they are session-scoped and work without a folder.
  const hasFolder = cwd !== '';

  // The model row lives inside Environment for folder-backed sessions and gets
  // its own section when the chat has no folder at all.
  const modelRow = activeSession ? (
    <Row
      icon={
        <ModelIcon
          provider={resolveModelProvider(
            modelInfo,
            activeSession.modelId,
            PROVIDER_MARKS[activeSession.provider],
          )}
          size={iconSize}
        />
      }
      label={
        isDroidProxyModel(modelInfo, activeSession.modelId) ? (
          <span className="flex items-center gap-1.5">
            <DroidProxyMark size={12} />
            <span className="min-w-0 flex-1 truncate">{shortModelName(modelLabel)}</span>
          </span>
        ) : (
          modelLabel
        )
      }
      title={modelLabel}
      trailing={
        reasoningEffort || ultracode ? (
          <span className="flex shrink-0 gap-1.5 text-caption leading-none text-muted">
            {reasoningEffort && (
              <span className={`capitalize ${hasUltraColor(reasoningEffort) ? 'text-ultra' : ''}`}>
                {reasoningEffort}
              </span>
            )}
            {ultracode && <span className="text-ultra">Ultracode</span>}
          </span>
        ) : undefined
      }
    />
  ) : null;

  const sections = (
    <>
      {/* Environment — git-backed rows only exist for folder-backed chats */}
      {activeSession && hasFolder && (
        <div>
          <SectionHeader inset title="Environment" />
          <EnvironmentSection
            cwd={cwd}
            env={git.env}
            branches={git.branches}
            worktrees={git.worktrees}
            diffStat={git.diffStat}
            diffMode={diffMode}
            onDiffModeChange={setDiffMode}
            refresh={git.refresh}
            live={working || agentsWorking}
            githubAvailability={githubSetup.availability}
            githubAction={githubSetup.action}
            githubError={githubSetup.error}
            githubManualGuideOpened={githubSetup.manualGuideOpened}
            githubAuthCode={githubSetup.authCode}
            githubAuthPopoverOpen={githubSetup.isAuthPopoverOpen}
            githubReady={githubSetup.isReady}
            onGithubSetupAction={githubSetup.runPrimaryAction}
            onShowGithubAuthPrompt={githubSetup.showAuthPrompt}
            onCloseGithubAuthPrompt={githubSetup.closeAuthPrompt}
            onCancelGithubAuthentication={githubSetup.cancelAuthentication}
            pr={pr.pr}
            appSessionId={activeAppSessionId}
            onOpenPr={() => {
              dispatch({
                type: 'OPEN_PULL_REQUESTS',
                cwd,
                number: pr.pr?.number ?? null,
              });
            }}
            onOpenReview={() => {
              dispatch({ type: 'SET_REVIEW_SCOPE', scope: diffModeToReviewScope(diffMode) });
              dispatch({ type: 'SET_REVIEW_OPEN', open: true });
            }}
            onPrCreated={pr.refresh}
          />
          {modelRow}
        </div>
      )}

      {/* Folderless chats skip the git rows entirely — no perpetual
              "Loading environment…" for a folder that doesn't exist. */}
      {activeSession && !hasFolder && (
        <div>
          <SectionHeader inset title="Model" />
          {modelRow}
        </div>
      )}

      {/* Subagents — keyed by session so the popover's open state resets
              on a session switch instead of leaking into the next session. */}
      {activeSession && agentRows.length > 0 && (
        <SubagentsSection key={activeSession.appSessionId} rows={agentRows} onSelect={openAgent} />
      )}

      {/* Spec — opens the full wiki reader for sessions that produced one */}
      {activeSession && activeSpec && (
        <div>
          <SectionHeader inset title="Spec" />
          <Row
            icon={<FileText className="size-icon-md" />}
            label={specTitle || 'Open spec'}
            title={specTitle || undefined}
            onClick={() => {
              dispatch({ type: 'SPEC_OPEN_WIKI', appSessionId: activeSession.appSessionId });
            }}
            trailing={
              <ChevronRight className="size-icon-sm text-muted/60 transition-colors group-hover:text-secondary" />
            }
          />
        </div>
      )}
    </>
  );

  if (phone) {
    return (
      <div data-testid="right-context-panel" className="px-2 pb-3">
        {sections}
      </div>
    );
  }

  return (
    <div
      data-testid="right-context-panel"
      className="pointer-events-none shrink-0 w-full pt-14 pb-3 px-3 h-full flex items-start"
    >
      {/* The card hugs its content (capped at the available height). The rows
          that used to arrive late and grow it — PR detection,
          subagent list — now share fixed slots or start collapsed, so the one
          remaining height change is the environment rows landing after mount. */}
      <Card
        elevation="floating"
        className="pointer-events-auto flex max-h-full w-full flex-col px-1.5"
      >
        {/* No close button: the top toolbar button toggles this panel. */}
        <PanelHeader title="Context">
          {working && <span className="shimmer-text text-caption font-medium">Working</span>}
        </PanelHeader>

        {/* The negative margin keeps the scrollbar on the card's edge, where
            its room stands in for the right padding. */}
        <div className="-mx-1.5 flex-1 min-h-0 overflow-y-auto pb-2 pl-1.5">{sections}</div>
      </Card>
    </div>
  );
}

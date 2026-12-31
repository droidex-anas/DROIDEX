import { motion, useReducedMotion } from 'framer-motion';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { AUTONOMY_LABELS } from '../../lib/autonomy';
import { toast } from '../../lib/toast';
import { BypassConfirmDialog } from '../../components/AutonomySelector';
import { Button } from '../../components/ui/Button';
import {
  automationTeammateId,
  ownTeammateId,
  type AutomationProposal,
  type AutomationSchedule,
  type TranscriptEvent,
} from '@droidex/protocol';
import {
  EditorRow,
  ScheduleControls,
  scheduleForKind,
  useInvalidScheduleInput,
} from './ScheduleControls';
import { AutomationOffer } from '../teammates/AutomationOffer';
import { useTeammates } from '../teammates/client';
import { AutomationModelPicker } from './AutomationModelPicker';
import {
  confirmAutomationProposal,
  requestAutomationSnapshot,
  useAutomationSnapshot,
} from './client';
import { automationModelSelectionIssue, validateAutomationModelSelection } from './modelSelection';
import { DoneByRow } from './DoneByRow';
import { SelectMenu } from './SelectMenu';
import { automationProposalIdFromText } from './toolNames';
import { useDoneBy } from './useDoneBy';
import {
  compactError,
  draftPreviewFromToolArgs,
  findProposalForCall,
  proposalState,
  type ProposalCardState,
} from './proposalCardState';
import {
  AUTOMATION_AUTONOMY_OPTIONS,
  CHECKOUT_OPTIONS,
  REPEAT_OPTIONS,
  changeOnceTimezone,
  formatSchedule,
  timeZoneOptions,
  validateAutomationDraft,
  workspaceLabel,
} from './schedule';
import type { AutomationDraft } from './types';

const EASE: [number, number, number, number] = [0.16, 1, 0.3, 1];

export function AutomationProposalCard({
  call,
  result,
  running,
}: {
  call: TranscriptEvent;
  result?: TranscriptEvent;
  running: boolean;
}) {
  const snapshot = useAutomationSnapshot();
  const proposalId = automationProposalIdFromText(result?.text);
  const teammates = useTeammates((all) => all.teammates);
  const loaded = useTeammates((all) => all.loaded);
  const chatTeammateId = useStoreSelector(({ sessions }) =>
    ownTeammateId(sessions[call.appSessionId]),
  );
  const fallback = useMemo(
    () =>
      draftPreviewFromToolArgs(call.toolArgs, (name) =>
        name === undefined
          ? chatTeammateId
          : teammates.find((one) => one.name.toLowerCase() === name.trim().toLowerCase())?.id,
      ),
    [call.toolArgs, chatTeammateId, teammates],
  );
  const proposal = useMemo(
    () => findProposalForCall(snapshot.proposals, call, fallback, proposalId),
    [call, fallback, proposalId, snapshot.proposals],
  );
  const draft = proposal?.draft ?? fallback;
  const toolError = result?.isError ? compactError(result.text) : null;

  useEffect(() => {
    if (proposal || toolError) return;
    // The card renders from the streamed call immediately, then asks twice for
    // authoritative proposal state. The second bounded request covers a bridge
    // reconnect or the small race where the tool call reaches the transcript a
    // moment before AutomationManager finishes persisting its proposal.
    requestAutomationSnapshot();
    const retry = window.setTimeout(requestAutomationSnapshot, 420);
    return () => {
      window.clearTimeout(retry);
    };
  }, [call.toolUseId, proposal, proposalId, toolError]);

  const teammateId = draft && automationTeammateId(draft.target);
  // Until the team is here, one that is on it would read as removed.
  if (teammateId && !loaded) return <div className="h-24" aria-busy="true" />;
  if (draft && teammateId)
    return (
      <AutomationOffer
        teammate={teammates.find(({ id }) => id === teammateId)}
        draft={draft}
        proposal={proposal}
        error={toolError}
      />
    );
  return (
    <ProposalEditor
      callId={call.id}
      proposal={proposal}
      draft={draft}
      toolError={toolError}
      running={running}
    />
  );
}

function ProposalEditor({
  callId,
  proposal,
  draft,
  toolError,
  running,
}: {
  callId: string;
  proposal: AutomationProposal | undefined;
  draft: AutomationDraft | null;
  toolError: string | null;
  running: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const dispatch = useStoreDispatch();
  const snapshot = useAutomationSnapshot();
  const models = useStoreSelector((state) => state.models);
  const workspaceCwds = useStoreSelector((state) => state.workspaceCwds);
  const [confirming, setConfirming] = useState(false);
  const [confirmBypassIntent, setConfirmBypassIntent] = useState<
    { kind: 'select' } | { kind: 'submit'; proposalId: string } | null
  >(null);
  const [acknowledgedBypassCallId, setAcknowledgedBypassCallId] = useState<string | null>(null);
  // Local edits stay on the card until confirm; the server proposal only
  // changes through confirmAutomationProposal, so there is one write path.
  const [overrides, setOverrides] = useState<AutomationDraft | null>(null);
  const bypassAcknowledged = acknowledgedBypassCallId === callId;
  const workingDraft = overrides ?? draft;
  const [invalidInput, setInvalidInput] = useInvalidScheduleInput(
    workingDraft?.schedule,
    workingDraft?.timezone,
    callId,
  );
  const selectedModel = workingDraft?.modelId
    ? models.find((candidate) => candidate.id === workingDraft.modelId)
    : undefined;
  const { teammateId, teammate, removed } = useDoneBy(workingDraft?.target);
  // A message into an existing session runs on that session's own model, and a teammate on its own.
  const modelDraft =
    workingDraft?.target.kind === 'existing-session' || teammateId ? null : workingDraft;
  const strictModelIssue = modelDraft
    ? validateAutomationModelSelection(models, modelDraft.modelId, modelDraft.reasoningEffort)
    : null;
  const displayModelIssue = modelDraft
    ? automationModelSelectionIssue(models, modelDraft.modelId, modelDraft.reasoningEffort)
    : null;
  const state = proposalState({
    running,
    proposal,
    toolError,
    modelIssue: removed ?? strictModelIssue,
  });
  const confirmedAutomation = proposal?.automationId
    ? snapshot.automations.find((automation) => automation.id === proposal.automationId)
    : undefined;
  const scheduledAutomationId =
    state.kind === 'scheduled' ? (proposal?.automationId ?? null) : null;
  const validation = workingDraft
    ? (removed ?? validateAutomationDraft(workingDraft, models))
    : null;

  const updateDraft = (patch: Partial<AutomationDraft>) => {
    if (!workingDraft) return;
    setOverrides({ ...workingDraft, ...patch });
  };
  const updateSchedule = (schedule: AutomationSchedule) => {
    updateDraft({ schedule });
  };
  const updateTimezone = (timezone: string) => {
    if (!workingDraft) return;
    if (workingDraft.schedule.kind !== 'once') {
      updateDraft({ timezone });
      return;
    }
    const result = changeOnceTimezone(
      workingDraft.schedule,
      workingDraft.timezone,
      timezone,
      invalidInput,
    );
    setInvalidInput(result.invalidInput, timezone);
    updateDraft({ timezone, schedule: result.schedule });
  };

  const runConfirm = async (expectedProposalId?: string) => {
    if (!proposal || confirming || strictModelIssue || validation || invalidInput) return;
    if (expectedProposalId && proposal.id !== expectedProposalId) return;
    setConfirming(true);
    try {
      await confirmAutomationProposal(proposal.id, overrides ?? undefined);
      toast.success('Automation scheduled.');
      setOverrides(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not schedule this automation.');
    } finally {
      setConfirming(false);
    }
  };

  const confirm = async () => {
    if (!proposal || confirming || strictModelIssue || validation || invalidInput) return;
    if (!teammateId && workingDraft?.autonomy === 'bypass' && !bypassAcknowledged) {
      setConfirmBypassIntent({ kind: 'submit', proposalId: proposal.id });
      return;
    }
    await runConfirm();
  };

  const confirmDisabled =
    !proposal ||
    confirming ||
    state.kind === 'failed' ||
    Boolean(validation) ||
    Boolean(invalidInput);
  const helper = validation ?? state.helper;

  return (
    <motion.section
      initial={reduceMotion ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.18, ease: EASE }}
      className="overflow-hidden rounded-lg bg-surface dark:bg-surface/35"
      aria-label="DROIDEX automation proposal"
    >
      <div className="px-4 pb-3 pt-3.5">
        <div className="flex items-center justify-between gap-3">
          <span className="text-label text-muted">DROIDEX automation</span>
          <StateIndicator state={state} />
        </div>
        {scheduledAutomationId && workingDraft ? (
          <h3 className="mt-2 text-prose font-semibold text-primary">{workingDraft.title}</h3>
        ) : (
          <input
            value={workingDraft?.title ?? ''}
            onChange={(event) => {
              updateDraft({ title: event.target.value });
            }}
            disabled={!workingDraft}
            placeholder={workingDraft ? 'Automation title' : 'Preparing automation'}
            aria-label="Automation title"
            className="mt-2 w-full bg-transparent text-prose font-semibold text-primary outline-none transition-colors placeholder:text-muted disabled:cursor-default"
          />
        )}
        <p className="mt-1 line-clamp-3 text-body text-muted">
          {workingDraft?.prompt ?? 'DROIDEX is resolving the schedule and run configuration.'}
        </p>
      </div>

      {workingDraft ? (
        scheduledAutomationId ? (
          <dl>
            <ViewRow
              label="Schedule"
              value={
                <span className="tabular-nums">
                  {formatSchedule(workingDraft.schedule, workingDraft.timezone)}
                </span>
              }
            />
            <ViewRow label="Time zone" value={workingDraft.timezone} />
            {teammateId ? (
              <ViewRow label="Done by" value={teammate?.name ?? 'A teammate'} />
            ) : (
              <>
                <ViewRow
                  label="Model"
                  value={
                    selectedModel
                      ? `${selectedModel.displayName} · ${workingDraft.reasoningEffort ?? 'default'} reasoning`
                      : (workingDraft.modelId ?? 'No model')
                  }
                />
                <ViewRow
                  label="Autonomy"
                  value={
                    <span
                      className={
                        workingDraft.autonomy === 'bypass' ? 'font-medium text-danger' : undefined
                      }
                    >
                      {AUTONOMY_LABELS[workingDraft.autonomy]}
                    </span>
                  }
                />
              </>
            )}
            <ViewRow
              label="Workspace"
              value={
                workingDraft.workspaceCwd
                  ? `${workspaceLabel(workingDraft.workspaceCwd)} · ${
                      workingDraft.executionMode === 'worktree'
                        ? 'Isolated worktree'
                        : 'Current checkout'
                    }`
                  : 'No workspace'
              }
            />
          </dl>
        ) : (
          <div className="px-4 pb-1 pt-1">
            <EditorRow label="Repeat">
              <SelectMenu
                value={workingDraft.schedule.kind}
                ariaLabel="Automation frequency"
                onChange={(value) => {
                  setInvalidInput(null);
                  updateSchedule(scheduleForKind(value, workingDraft.schedule));
                }}
                options={REPEAT_OPTIONS}
              />
            </EditorRow>
            <ScheduleControls
              schedule={workingDraft.schedule}
              invalidInput={invalidInput}
              onInvalidInputChange={setInvalidInput}
              timezone={workingDraft.timezone}
              onChange={updateSchedule}
            />
            <EditorRow label="Time zone">
              <SelectMenu
                value={workingDraft.timezone}
                ariaLabel="Automation timezone"
                placeholder={workingDraft.timezone}
                searchable
                width={340}
                options={timeZoneOptions()}
                onChange={updateTimezone}
              />
            </EditorRow>
            {workingDraft.target.kind === 'new-session' && (
              <DoneByRow
                target={workingDraft.target}
                onChange={(target) => {
                  updateDraft({ target });
                }}
              />
            )}
            {!teammateId && (
              <>
                <EditorRow label="Model">
                  <AutomationModelPicker
                    models={models}
                    modelId={workingDraft.modelId}
                    reasoningEffort={workingDraft.reasoningEffort}
                    onChange={(selection) => {
                      updateDraft({
                        modelId: selection.modelId,
                        reasoningEffort: selection.reasoningEffort,
                      });
                    }}
                  />
                </EditorRow>
                <EditorRow label="Autonomy">
                  <SelectMenu
                    value={workingDraft.autonomy}
                    ariaLabel="Automation autonomy"
                    onChange={(value) => {
                      if (value === 'bypass' && workingDraft.autonomy !== 'bypass') {
                        setConfirmBypassIntent({ kind: 'select' });
                        return;
                      }
                      if (value !== 'bypass') setAcknowledgedBypassCallId(null);
                      updateDraft({ autonomy: value });
                    }}
                    options={AUTOMATION_AUTONOMY_OPTIONS}
                  />
                  {confirmBypassIntent !== null && (
                    <BypassConfirmDialog
                      scope="automation"
                      onCancel={() => {
                        setConfirmBypassIntent(null);
                      }}
                      onConfirm={() => {
                        const intent = confirmBypassIntent;
                        setConfirmBypassIntent(null);
                        setAcknowledgedBypassCallId(callId);
                        if (intent.kind === 'submit') {
                          void runConfirm(intent.proposalId);
                        } else {
                          updateDraft({ autonomy: 'bypass' });
                        }
                      }}
                    />
                  )}
                </EditorRow>
              </>
            )}
            <EditorRow label="Workspace">
              <SelectMenu
                value={workingDraft.workspaceCwd ?? ''}
                ariaLabel="Automation workspace"
                searchable
                width={330}
                onChange={(value) => {
                  updateDraft({
                    workspaceCwd: value || null,
                    executionMode: value ? workingDraft.executionMode : 'local',
                  });
                }}
                options={[
                  { value: '', label: 'No workspace', detail: 'Run as a folder-less chat' },
                  ...workspaceCwds.map((cwd) => ({
                    value: cwd,
                    label: workspaceLabel(cwd),
                    detail: cwd,
                  })),
                ]}
              />
            </EditorRow>
            <EditorRow label="Checkout">
              <SelectMenu
                value={workingDraft.executionMode}
                ariaLabel="Automation checkout mode"
                disabled={!workingDraft.workspaceCwd}
                onChange={(value) => {
                  updateDraft({ executionMode: value === 'worktree' ? 'worktree' : 'local' });
                }}
                options={CHECKOUT_OPTIONS}
              />
            </EditorRow>
          </div>
        )
      ) : null}

      {(toolError ?? displayModelIssue) && state.kind !== 'scheduled' && (
        <div className="px-4 py-2.5">
          <p className={`text-body ${toolError ? 'text-danger' : 'text-warning'}`}>
            {toolError ?? displayModelIssue}
          </p>
        </div>
      )}

      <div className="flex min-h-12 items-center justify-between gap-3 bg-bg/20 px-4 py-2.5">
        <span className="text-caption text-muted">{helper}</span>
        <div className="flex shrink-0 items-center gap-2">
          {scheduledAutomationId ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                dispatch({ type: 'OPEN_AUTOMATIONS', automationId: scheduledAutomationId });
              }}
            >
              Open automation
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              onClick={() => void confirm()}
              disabled={confirmDisabled}
            >
              {confirming ? 'Scheduling…' : 'Confirm automation'}
            </Button>
          )}
        </div>
      </div>

      {confirmedAutomation?.nextRunAt && (
        <div className="sr-only">
          Next run at {new Date(confirmedAutomation.nextRunAt).toString()}
        </div>
      )}
    </motion.section>
  );
}

function StateIndicator({ state }: { state: ProposalCardState }) {
  const dot =
    state.kind === 'failed'
      ? 'bg-danger'
      : state.kind === 'review'
        ? 'bg-warning'
        : state.kind === 'preparing'
          ? 'bg-muted animate-pulse motion-reduce:animate-none'
          : 'bg-secondary';
  return (
    <span className="inline-flex items-center gap-2 text-label text-muted">
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      {state.label}
    </span>
  );
}

function ViewRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-4 py-2.5">
      <dt className="shrink-0 text-caption text-muted">{label}</dt>
      <dd className="min-w-0 truncate text-right text-label text-secondary">{value}</dd>
    </div>
  );
}

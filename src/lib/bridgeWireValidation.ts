import { isPrAutoFixWatch } from '@droidex/protocol';
import { SECRET_SERVICES, SECRET_STATUSES, isProjectToolSet } from '@droidex/protocol';
import { isCanvasEvent } from '../features/canvas/wireValidation';
import type {
  BridgeResetMessage,
  BridgeRuntimeSnapshot,
  BridgeSnapshotMessage,
  InterruptedSessionRecord,
  PersistenceRecovery,
  ServerEvent,
  ServerEventBatch,
  ServerWireMessage,
  StreamFidelity,
} from '@droidex/protocol';
import { isAutomationSnapshot } from '../features/automations/wireValidation';
import { isProjectEvent } from './projectWireValidation';
import {
  isDroidProfile,
  isModelInfo,
  isProviderKind,
  isProviderStatus,
  isProviderUsage,
  isSkillInfo,
} from '../features/providers/wireValidation';

export function serverWireMessage(value: unknown): ServerWireMessage | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null;
  if (value.type === 'events.batch') return eventBatch(value);
  if (value.type === 'bridge.reset') return bridgeReset(value);
  if (value.type === 'bridge.snapshot') return bridgeSnapshot(value);
  if (value.type.startsWith('library.') && isServerEvent(value)) {
    return value as Extract<ServerWireMessage, { type: `library.${string}` }>;
  }
  return directError(value);
}

function directError(
  value: Record<string, unknown>,
): Extract<ServerEvent, { type: 'error' }> | null {
  if (value.type !== 'error' || typeof value.message !== 'string') return null;
  return value as unknown as Extract<ServerEvent, { type: 'error' }>;
}

function eventBatch(value: Record<string, unknown>): ServerEventBatch | null {
  const generation = value.generation;
  const firstSeq = value.firstSeq;
  const lastSeq = value.lastSeq;
  const events = value.events;
  if (typeof generation !== 'string' || generation.length === 0) return null;
  if (!positiveSafeInteger(firstSeq) || !positiveSafeInteger(lastSeq)) return null;
  if (lastSeq < firstSeq || !Array.isArray(events) || events.length === 0) return null;
  if (!hasOrderedBatchEntries(events, firstSeq, lastSeq)) return null;
  return value as unknown as ServerEventBatch;
}

function hasOrderedBatchEntries(events: unknown[], firstSeq: number, lastSeq: number): boolean {
  let previousSeq = firstSeq - 1;
  for (const entry of events) {
    if (!isRecord(entry) || !positiveSafeInteger(entry.seq)) {
      return false;
    }
    const seq = entry.seq;
    if (seq <= previousSeq || seq < firstSeq || seq > lastSeq) return false;
    previousSeq = seq;
  }
  return previousSeq === lastSeq;
}

function bridgeReset(value: Record<string, unknown>): BridgeResetMessage | null {
  if (
    typeof value.generation !== 'string' ||
    value.generation.length === 0 ||
    !nonNegativeSafeInteger(value.lastSeq) ||
    value.reason !== 'invalid_resume'
  ) {
    return null;
  }
  return value as unknown as BridgeResetMessage;
}

function bridgeSnapshot(value: Record<string, unknown>): BridgeSnapshotMessage | null {
  const snapshot = runtimeSnapshot(value.snapshot);
  if (
    typeof value.generation !== 'string' ||
    value.generation.length === 0 ||
    !nonNegativeSafeInteger(value.lastSeq) ||
    (value.reason !== 'generation_changed' && value.reason !== 'replay_unavailable') ||
    snapshot === null
  ) {
    return null;
  }
  return value as unknown as BridgeSnapshotMessage;
}

function runtimeSnapshot(value: unknown): BridgeRuntimeSnapshot | null {
  if (!isRecord(value) || !isRuntimeStatus(value.runtime)) return null;
  if (!Array.isArray(value.sessions) || !value.sessions.every(isSessionSummary)) return null;
  if (!Array.isArray(value.children) || !value.children.every(isChildSessionSummary)) return null;
  if (
    value.prAutoFixWatches !== undefined &&
    (!Array.isArray(value.prAutoFixWatches) || !value.prAutoFixWatches.every(isPrAutoFixWatch))
  )
    return null;
  if (!processSnapshot(value.processes)) return null;
  if (!persistenceRecovery(value.persistence)) return null;
  if (!Array.isArray(value.interrupted) || !value.interrupted.every(interruptedRecord)) return null;
  return value as unknown as BridgeRuntimeSnapshot;
}
function processSnapshot(value: unknown): boolean {
  return isRecord(value) && Object.values(value).every(processList);
}
function processList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (p: unknown) =>
        isRecord(p) &&
        positiveSafeInteger(p.pid) &&
        (p.managedId === undefined ||
          (typeof p.managedId === 'string' && p.managedId.length > 0)) &&
        typeof p.name === 'string' &&
        typeof p.command === 'string' &&
        (p.originCommand === undefined || typeof p.originCommand === 'string') &&
        nonNegativeSafeInteger(p.startedAt) &&
        Array.isArray(p.ports) &&
        p.ports.every(positiveSafeInteger),
    )
  );
}

function persistenceRecovery(value: unknown): value is PersistenceRecovery {
  return (
    isRecord(value) &&
    typeof value.durable === 'boolean' &&
    typeof value.hadUnflushedWork === 'boolean' &&
    isOptionalString(value.message) &&
    isOptionalString(value.unavailableReason) &&
    isOptionalString(value.searchUnavailableReason)
  );
}

function interruptedRecord(value: unknown): value is InterruptedSessionRecord {
  return (
    isRecord(value) &&
    typeof value.appSessionId === 'string' &&
    value.appSessionId.length > 0 &&
    typeof value.reason === 'string' &&
    (value.childSessionId === undefined || typeof value.childSessionId === 'string')
  );
}

// eslint-disable-next-line complexity -- one exhaustive switch validates every inbound event
export function isServerEvent(value: unknown): value is ServerEvent {
  if (!isRecord(value) || typeof value.type !== 'string') return false;
  // Runtime `type` is a string; narrowing to the union makes a missing variant fail this switch.
  const type = value.type as ServerEvent['type'];
  switch (type) {
    case 'pr_autofix.snapshot':
      return (
        Array.isArray(value.prAutoFixWatches) && value.prAutoFixWatches.every(isPrAutoFixWatch)
      );
    case 'pr_autofix.updated':
      return (
        typeof value.appSessionId === 'string' &&
        !!value.appSessionId &&
        (value.watch === null ||
          (isPrAutoFixWatch(value.watch) && value.watch.appSessionId === value.appSessionId))
      );
    case 'projects.snapshot':
    case 'project.result':
    case 'project.files.result':
    case 'project.plan.result':
    case 'project.file.result':
      return isProjectEvent(value);
    case 'canvas.summaries':
    case 'canvas.snapshot':
    case 'canvas.change':
    case 'canvas.result':
    case 'canvas.captureRequest':
    case 'canvas.designSystemsChanged':
      return isCanvasEvent(value);
    case 'connection':
      return value.status === 'connected' || value.status === 'error';
    case 'runtime.updated':
      return isRuntimeStatus(value.status);
    case 'env.report':
      return isEnvironmentReport(value.report);
    case 'cli.install.progress':
      return (
        (value.phase === 'install' || value.phase === 'update') &&
        (value.stream === 'stdout' || value.stream === 'stderr') &&
        typeof value.line === 'string'
      );
    case 'cli.install.done':
      return (
        (value.phase === 'install' || value.phase === 'update') &&
        typeof value.ok === 'boolean' &&
        typeof value.exitCode === 'number'
      );
    case 'harness.cli.report':
      return Array.isArray(value.clis) && value.clis.every(isHarnessCliState);
    case 'harness.cli.install.progress':
      return (
        isHarnessCliProvider(value.provider) &&
        (value.stream === 'stdout' || value.stream === 'stderr') &&
        typeof value.line === 'string'
      );
    case 'harness.cli.install.done':
      return (
        isHarnessCliProvider(value.provider) &&
        typeof value.ok === 'boolean' &&
        typeof value.exitCode === 'number'
      );
    case 'harness.cli.update.done':
      return (
        isHarnessCliProvider(value.provider) &&
        typeof value.ok === 'boolean' &&
        isOptionalString(value.previousVersion) &&
        isOptionalString(value.version)
      );
    case 'droidproxy.report':
      return isDroidProxyStatus(value.status);
    case 'droidproxy.login.started':
      return isDroidProxyProviderKey(value.provider);
    case 'droidproxy.account.updated':
      return (
        isDroidProxyProviderKey(value.provider) &&
        typeof value.id === 'string' &&
        typeof value.enabled === 'boolean' &&
        typeof value.ok === 'boolean' &&
        isOptionalString(value.message)
      );
    case 'droidproxy.login.done':
      return (
        isDroidProxyProviderKey(value.provider) &&
        typeof value.ok === 'boolean' &&
        (value.cancelled === undefined || value.cancelled === true) &&
        isOptionalString(value.message)
      );
    case 'droidproxy.install.progress':
      return (
        isDroidProxyInstallPhase(value.phase) &&
        (value.receivedBytes === undefined || typeof value.receivedBytes === 'number') &&
        (value.totalBytes === undefined || typeof value.totalBytes === 'number')
      );
    case 'droidproxy.install.done':
      return (
        typeof value.ok === 'boolean' &&
        (value.cancelled === undefined || value.cancelled === true) &&
        isOptionalString(value.message)
      );
    case 'droidproxy.factoryModels.applied':
      return (
        typeof value.ok === 'boolean' &&
        typeof value.applied === 'number' &&
        typeof value.removed === 'number' &&
        isOptionalString(value.backupPath) &&
        isOptionalString(value.message)
      );
    case 'session.created':
    case 'session.forked':
      return typeof value.clientRef === 'string' && isSessionSummary(value.session);
    case 'session.updated':
      return isSessionSummary(value.session);
    case 'session.steerWithdrawn':
      return (
        hasStrings(value, ['appSessionId', 'steerId', 'requestId']) &&
        typeof value.withdrawn === 'boolean' &&
        (value.text === undefined || typeof value.text === 'string') &&
        (value.mentions === undefined ||
          (Array.isArray(value.mentions) &&
            value.mentions.every(
              (mention: unknown) =>
                isRecord(mention) &&
                typeof mention.name === 'string' &&
                typeof mention.kind === 'string',
            )))
      );
    case 'session.model_update_applied':
    case 'session.autonomy_update_applied':
      return hasStrings(value, ['appSessionId', 'requestId']);
    case 'session.closed':
    case 'browser.closed':
      return typeof value.appSessionId === 'string';
    case 'session.processes':
      return typeof value.appSessionId === 'string' && processList(value.processes);
    case 'sessions.processes':
      return processSnapshot(value.processes);
    case 'sessions.cwdReanchored':
      return (
        typeof value.requestId === 'string' &&
        typeof value.ok === 'boolean' &&
        typeof value.count === 'number'
      );
    case 'sessions.worktreeRemoved':
      return (
        typeof value.requestId === 'string' &&
        isRecord(value.result) &&
        ['removed', 'removedWithoutReanchor', 'skipped', 'failed'].includes(
          String(value.result.status),
        )
      );
    case 'session.markdownExported':
      return (
        typeof value.requestId === 'string' &&
        typeof value.ok === 'boolean' &&
        (value.ok ? typeof value.markdown === 'string' : typeof value.message === 'string')
      );
    case 'child.updated':
      return isChildUpdatedEvent(value);
    case 'child.error':
      return (
        hasStrings(value, [
          'parentAppSessionId',
          'childSessionId',
          'operation',
          'code',
          'message',
        ]) &&
        (value.requestId === null || typeof value.requestId === 'string')
      );
    case 'event.appended':
      return isTranscriptEvent(value.event);
    case 'approval.requested':
      return isPermissionRequest(value.request);
    case 'question.requested':
      return isSessionQuestion(value.question);
    case 'secret.requested':
      return isSecretRequest(value.request);
    case 'secret.run_requested':
      return isSecretRun(value.run);
    case 'secret.outside_opened':
      return isOutsideSecretCard(value.card);
    case 'secret.outside_closed':
      return hasStrings(value, ['requestId']);
    case 'interaction.cancelled':
      return (
        hasStrings(value, ['appSessionId', 'requestId']) &&
        (value.answeredByUser === undefined || value.answeredByUser === true)
      );
    case 'question.answered':
      return hasStrings(value, ['appSessionId', 'requestId']);
    case 'context.updated':
      return hasStrings(value, ['appSessionId', 'sourceSessionId']) && isContextStats(value.stats);
    case 'catalog.updated':
      if (!Array.isArray(value.items)) return false;
      if (value.catalog === 'models') return value.items.every(isModelInfo);
      if (value.catalog === 'skills') return value.items.every(isSkillInfo);
      return false;
    case 'provider.status':
      return Array.isArray(value.statuses) && value.statuses.every(isProviderStatus);
    case 'usage.updated':
      return isProviderUsage(value.usage);
    case 'settings.defaults':
      return isRecord(value.defaults);
    case 'error':
    case 'browser.error':
      return typeof value.message === 'string';
    case 'mission.features':
      return (
        typeof value.appSessionId === 'string' &&
        Array.isArray(value.features) &&
        value.features.every(isBridgeFeature)
      );
    case 'mission.progress':
      return typeof value.appSessionId === 'string' && progressArray(value.entries);
    case 'session.child':
      return (
        value.event === 'upserted' &&
        isChildSessionSummary(value.child) &&
        typeof value.runtimeAvailable === 'boolean' &&
        nonNegativeSafeInteger(value.runtimeGeneration)
      );
    case 'sessions.list':
      return (
        Array.isArray(value.sessions) &&
        value.sessions.every(isSessionSummary) &&
        isEarlierSessionCounts(value.earlierSessionsByCwd) &&
        (value.catalogComplete === undefined || typeof value.catalogComplete === 'boolean')
      );
    case 'session.history':
      return (
        typeof value.appSessionId === 'string' &&
        isOptionalString(value.childSessionId) &&
        (value.mode === undefined ||
          value.mode === 'replace' ||
          value.mode === 'prepend' ||
          value.mode === 'refresh' ||
          value.mode === 'slice') &&
        (value.mode !== 'refresh' ||
          (typeof value.childSessionId === 'string' && value.childSessionId.length > 0)) &&
        (value.mode !== 'slice' || isTurnRange(value.turnRange)) &&
        (value.turnRange === undefined || isTurnRange(value.turnRange)) &&
        (value.turnOutline === undefined ||
          (Array.isArray(value.turnOutline) && value.turnOutline.every(isTurnOutline))) &&
        (value.pullRequestUpdates === undefined ||
          (value.childSessionId === undefined &&
            Array.isArray(value.pullRequestUpdates) &&
            value.pullRequestUpdates.every(
              (entry) =>
                isRecord(entry) && Number.isFinite(entry.ts) && isPullRequestUpdate(entry.update),
            ))) &&
        progressArray(value.progress) &&
        Array.isArray(value.transcripts) &&
        value.transcripts.every(isTranscriptEvent)
      );
    case 'session.history.error':
      return (
        hasStrings(value, ['appSessionId', 'message']) &&
        isOptionalString(value.childSessionId) &&
        (value.turnRange === undefined || isTurnRange(value.turnRange))
      );
    case 'sessions.searchResults':
      return (
        typeof value.requestId === 'string' &&
        recordArray(value.results) &&
        typeof value.indexingIncomplete === 'boolean'
      );
    case 'history.persistenceRecovered':
      return true;
    case 'history.list':
      return Array.isArray(value.sessions) && value.sessions.every(isSessionHistoryEntry);
    case 'browser.updated':
      return isBrowserState(value.state);
    case 'sidebar.request':
      return isSidebarRequest(value.request);
    case 'mcp.authRequested':
      return typeof value.requestId === 'string';
    case 'mcp.catalog':
      return (
        typeof value.requestId === 'string' &&
        recordArray(value.servers) &&
        recordArray(value.tools) &&
        isRecord(value.summary)
      );
    case 'mcp.error':
      return hasStrings(value, ['requestId', 'message']);
    case 'automations.snapshot':
      return isAutomationSnapshot(value.snapshot);
    case 'automations.result':
      return (
        typeof value.requestId === 'string' &&
        ((value.ok === true && (value.runId === undefined || typeof value.runId === 'string')) ||
          (value.ok === false && typeof value.error === 'string'))
      );
    case 'voice.answer':
      return hasStrings(value, ['appSessionId', 'sdp', 'attempt']);
    case 'voice.state':
      return (
        typeof value.appSessionId === 'string' &&
        (value.status === 'live' || value.status === 'closed')
      );
    case 'voice.transcript':
      return (
        hasStrings(value, ['appSessionId', 'text']) &&
        (value.role === 'user' || value.role === 'assistant') &&
        typeof value.final === 'boolean'
      );
    case 'voice.voices':
      return (
        typeof value.appSessionId === 'string' &&
        Array.isArray(value.voices) &&
        value.voices.every((voice) => typeof voice === 'string') &&
        isOptionalString(value.defaultVoice)
      );
    case 'voice.error':
      return hasStrings(value, ['appSessionId', 'message']);
    case 'library.snapshot':
      return isRecord(value.snapshot);
    case 'library.artifact.search.result':
      return typeof value.requestId === 'string' && Array.isArray(value.artifacts);
    case 'library.artifact.content':
      return typeof value.requestId === 'string' && isRecord(value.content);
    case 'library.artifact.created':
      return isRecord(value.artifact);
    case 'library.memory.search.result':
      return typeof value.requestId === 'string' && Array.isArray(value.memories);
    case 'library.memory.headerPreview.result':
      return typeof value.requestId === 'string' && isRecord(value.preview);
    case 'library.import.sources':
      return typeof value.requestId === 'string' && Array.isArray(value.sources);
    case 'library.import.result':
      return typeof value.requestId === 'string' && typeof value.importedCount === 'number';
    case 'library.backfill.result':
      return (
        typeof value.requestId === 'string' &&
        typeof value.artifactsAdded === 'number' &&
        typeof value.memoriesAdded === 'number'
      );
    case 'library.skill.installed':
      return hasStrings(value, ['requestId', 'path']) && typeof value.created === 'boolean';
    case 'library.changed':
      return true;
    case 'library.error':
      return typeof value.message === 'string';
    default: {
      const unexpected: never = type;
      void unexpected;
      return false;
    }
  }
}

function isSessionSummary(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, [
      'appSessionId',
      'provider',
      'sessionPurpose',
      'interactionMode',
      'role',
      'title',
      'goal',
      'cwd',
      'autonomy',
      'phase',
    ]) &&
    isProviderKind(value.provider) &&
    Array.isArray(value.features) &&
    value.features.every(isBridgeFeature) &&
    hasNumbers(value, ['tokensIn', 'tokensOut', 'contextTokens', 'createdAt', 'updatedAt']) &&
    isOptionalString(value.interruptReason) &&
    isOptionalString(value.resumeId) &&
    isOptionalCanvasTools(value.canvasTools) &&
    (value.projectTools === undefined || isProjectToolSet(value.projectTools)) &&
    (value.reportsHeld === undefined || value.reportsHeld === true) &&
    (value.startedBy === undefined || isChatStarter(value.startedBy)) &&
    (value.projectThread === undefined || value.projectThread === true) &&
    (value.droidProfile === undefined ||
      (value.provider === 'droid' && isDroidProfile(value.droidProfile))) &&
    isOptionalBoolean(value.fastMode) &&
    isOptionalContextWindow(value.contextWindowTokens) &&
    (value.pendingSteers === undefined ||
      (Array.isArray(value.pendingSteers) &&
        value.pendingSteers.every(
          (steer) =>
            isRecord(steer) &&
            hasStrings(steer, ['id', 'text']) &&
            typeof steer.canWithdraw === 'boolean',
        ))) &&
    (value.lineage === undefined || isSessionLineage(value.lineage)) &&
    (value.usageLimit === undefined || isUsageLimit(value.usageLimit)) &&
    (value.failedMcpServers === undefined || stringArray(value.failedMcpServers))
  );
}

function isChatStarter(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.by === 'outside') return typeof value.clientId === 'string';
  return (
    value.by === 'chat' &&
    typeof value.appSessionId === 'string' &&
    typeof value.reportBack === 'boolean'
  );
}

// As strict as the sidecar that writes it: one bad summary rejects the whole
// session list.
function isUsageLimit(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.window === undefined ||
      value.window === 'five_hour' ||
      value.window === 'daily' ||
      value.window === 'weekly' ||
      value.window === 'monthly') &&
    isOptionalString(value.model) &&
    (value.resetsAt === undefined || nonNegativeSafeInteger(value.resetsAt))
  );
}

function isSessionLineage(value: unknown): boolean {
  return (
    isRecord(value) &&
    (value.kind === 'fork' || value.kind === 'side') &&
    typeof value.sourceAppSessionId === 'string' &&
    typeof value.forkedAt === 'number'
  );
}

function isStreamFidelity(value: unknown): value is StreamFidelity {
  return value === 'token' || value === 'tool' || value === 'state';
}

function isChildSessionSummary(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, ['parentAppSessionId', 'childSessionId', 'role', 'status', 'modelId']) &&
    (value.role === 'worker' || value.role === 'validator') &&
    ['pending', 'running', 'paused', 'completed', 'failed'].includes(value.status as string) &&
    typeof value.transcriptAvailable === 'boolean' &&
    isStreamFidelity(value.streamFidelity) &&
    isOptionalString(value.group) &&
    isOptionalString(value.phase) &&
    isOptionalNonNegativeInteger(value.startedAt) &&
    isOptionalNonNegativeInteger(value.settledAt) &&
    isOptionalNonNegativeInteger(value.tokensUsed)
  );
}

function isTranscriptEvent(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const textUpdate = value.textUpdate;
  if (
    textUpdate !== undefined &&
    (!isRecord(textUpdate) ||
      typeof textUpdate.messageId !== 'string' ||
      textUpdate.messageId.length === 0 ||
      (textUpdate.kind !== 'delta' && textUpdate.kind !== 'snapshot') ||
      (value.kind !== 'text' && value.kind !== 'thinking') ||
      typeof value.text !== 'string' ||
      value.author !== undefined ||
      (value.spoken !== undefined && value.spoken !== false))
  )
    return false;
  const switched = value.modelSwitch;
  if (
    switched !== undefined &&
    (!isRecord(switched) ||
      !hasStrings(switched, ['from', 'to']) ||
      (switched.cause !== undefined &&
        switched.cause !== 'harness' &&
        switched.cause !== 'usage_limit'))
  )
    return false;
  return (
    hasStrings(value, ['id', 'appSessionId', 'sourceSessionId', 'role', 'kind']) &&
    typeof value.ts === 'number' &&
    (value.errorKind === undefined || value.errorKind === 'usage_limit') &&
    (value.resetsAt === undefined || nonNegativeSafeInteger(value.resetsAt)) &&
    isOptionalString(value.pollsChildSessionId) &&
    (value.interrupted === undefined || value.interrupted === true) &&
    (value.pullRequestUpdate === undefined ||
      (value.kind === 'status' && isPullRequestUpdate(value.pullRequestUpdate))) &&
    (value.transient === undefined || value.transient === true) &&
    isOptionalString(value.forkPointId) &&
    isOptionalString(value.steerId) &&
    (value.sideChatReplies === undefined || stringArray(value.sideChatReplies)) &&
    (value.canvasFrames === undefined || stringArray(value.canvasFrames)) &&
    (value.canvasComponents === undefined || stringArray(value.canvasComponents)) &&
    (value.canvasActivity === undefined || isCanvasActivity(value.canvasActivity))
  );
}

function isPullRequestUpdate(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.url === 'string' &&
    nonNegativeSafeInteger(value.number) &&
    (value.change === 'merged' ||
      value.change === 'closed' ||
      value.change === 'comment' ||
      value.change === 'other') &&
    isOptionalString(value.from)
  );
}

// An artifact card opens the canvas and frame this names, so it is checked whole.
function isCanvasActivity(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, ['toolUseId', 'message']) &&
    ['create', 'write', 'inspect', 'arrange', 'remove', 'annotate', 'theme', 'image'].includes(
      value.action as string,
    ) &&
    ['running', 'completed', 'failed'].includes(value.state as string) &&
    stringArray(value.designIds) &&
    isOptionalString(value.canvasId) &&
    isOptionalString(value.title) &&
    isOptionalString(value.revisionId) &&
    (value.firstArtifact === undefined || value.firstArtifact === true) &&
    (value.designSystem === undefined || isKitActivity(value.designSystem))
  );
}

// A kit chip opens the document this names.
function isKitActivity(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    positiveSafeInteger(value.version) &&
    ['saved', 'proposed', 'applied'].includes(value.status as string)
  );
}

function isPermissionRequest(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, ['appSessionId', 'requestId', 'kind', 'title', 'detail']) &&
    isPermissionKind(value.kind) &&
    typeof value.canAlwaysAllow === 'boolean' &&
    (value.diff === undefined || typeof value.diff === 'string') &&
    'raw' in value
  );
}

function isPermissionKind(value: unknown): boolean {
  return (
    value === 'edit' ||
    value === 'exec' ||
    value === 'create' ||
    value === 'apply_patch' ||
    value === 'mcp' ||
    value === 'spec' ||
    value === 'mission_plan' ||
    value === 'other'
  );
}

function isBridgeFeature(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, ['id', 'description', 'status', 'skillName']) &&
    (value.status === 'pending' ||
      value.status === 'in_progress' ||
      value.status === 'completed' ||
      value.status === 'cancelled') &&
    stringArray(value.preconditions) &&
    stringArray(value.expectedBehavior) &&
    stringArray(value.verificationSteps) &&
    (value.fulfills === undefined || stringArray(value.fulfills)) &&
    (value.milestone === undefined || typeof value.milestone === 'string')
  );
}

function isSessionQuestion(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, ['appSessionId', 'requestId']) &&
    Array.isArray(value.questions) &&
    value.questions.every(
      (question) =>
        isRecord(question) &&
        typeof question.index === 'number' &&
        typeof question.question === 'string' &&
        (question.header === undefined || typeof question.header === 'string') &&
        (question.multiSelect === undefined || typeof question.multiSelect === 'boolean') &&
        Array.isArray(question.options) &&
        question.options.every(
          (option) =>
            isRecord(option) &&
            typeof option.label === 'string' &&
            (option.description === undefined || typeof option.description === 'string'),
        ),
    )
  );
}

// The cards look up a service's and a status's wording, so an unknown one is malformed.
const isSecretService = (value: unknown) => SECRET_SERVICES.some((known) => known === value);

// A chat's card names its chat; an outside agent's names the agent instead.
function isSecretRequest(value: unknown, inChat = true): boolean {
  return (
    isRecord(value) &&
    (!inChat || typeof value.appSessionId === 'string') &&
    hasStrings(value, ['requestId', 'name', 'label', 'service', 'reason']) &&
    isSecretService(value.service) &&
    Array.isArray(value.saved) &&
    value.saved.every(
      (saved) =>
        isRecord(saved) &&
        hasStrings(saved, ['id', 'name', 'label']) &&
        isSecretService(saved.service) &&
        SECRET_STATUSES.some((known) => known === saved.status),
    )
  );
}

function isSecretRun(value: unknown, inChat = true): boolean {
  return (
    isRecord(value) &&
    (!inChat || typeof value.appSessionId === 'string') &&
    hasStrings(value, ['requestId', 'resolvedPath', 'cwd']) &&
    stringArray(value.argv) &&
    stringArray(value.secrets) &&
    stringArray(value.warnings) &&
    isOptionalString(value.stdin)
  );
}

function isOutsideSecretCard(value: unknown): boolean {
  if (!isRecord(value) || !isRecord(value.agent) || !hasStrings(value.agent, ['id', 'name']))
    return false;
  if (value.kind === 'request') return isSecretRequest(value, false);
  return value.kind === 'run' && isSecretRun(value, false);
}

function isContextStats(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasNumbers(value, ['used', 'remaining', 'limit']) &&
    (value.accuracy === 'exact' || value.accuracy === 'estimated') &&
    typeof value.updatedAt === 'string'
  );
}

function isChildUpdatedEvent(value: Record<string, unknown>): boolean {
  if (!hasStrings(value, ['parentAppSessionId', 'childSessionId', 'requestId'])) return false;
  if (value.access === 'history') return true;
  return value.access === 'ready' && nonNegativeSafeInteger(value.runtimeGeneration);
}

function isRuntimeStatus(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.mode === 'cli_auth' &&
    typeof value.droidPath === 'string' &&
    typeof value.apiKeyConfigured === 'boolean'
  );
}

function isEnvironmentReport(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, ['platform', 'arch', 'osVersion']) &&
    isRecord(value.node) &&
    isRecord(value.cli) &&
    isRecord(value.packageManagers) &&
    isRecord(value.auth) &&
    stringArray(value.availableChannels)
  );
}

function isHarnessCliProvider(value: unknown): boolean {
  return value === 'claude' || value === 'codex' || value === 'devin' || value === 'opencode';
}

function isHarnessCliState(value: unknown): boolean {
  if (!isRecord(value) || !isHarnessCliProvider(value.provider)) return false;
  if (value.installed === false) return true;
  return (
    value.installed === true &&
    typeof value.path === 'string' &&
    (value.source === 'homebrew' ||
      value.source === 'npm' ||
      value.source === 'native' ||
      value.source === 'chatgpt') &&
    isOptionalString(value.version) &&
    typeof value.updating === 'boolean' &&
    isOptionalString(value.updateError)
  );
}
function isDroidProxyProviderKey(value: unknown): boolean {
  return (
    value === 'claude' ||
    value === 'codex' ||
    value === 'antigravity' ||
    value === 'kimi' ||
    value === 'junie' ||
    value === 'grok' ||
    value === 'copilot' ||
    value === 'meta'
  );
}
function isDroidProxyInstallPhase(value: unknown): boolean {
  return (
    value === 'downloading' ||
    value === 'verifying' ||
    value === 'installing' ||
    value === 'launching' ||
    value === 'applying'
  );
}
function isDroidProxyAccount(value: unknown): boolean {
  return (
    isRecord(value) &&
    isDroidProxyProviderKey(value.provider) &&
    isOptionalString(value.id) &&
    isOptionalString(value.email) &&
    isOptionalString(value.login) &&
    isOptionalString(value.expired) &&
    typeof value.disabled === 'boolean'
  );
}
function isDroidProxyProviderState(value: unknown): boolean {
  return (
    isRecord(value) &&
    isDroidProxyProviderKey(value.provider) &&
    typeof value.enabled === 'boolean' &&
    typeof value.canLoginHere === 'boolean' &&
    Array.isArray(value.accounts) &&
    value.accounts.every(isDroidProxyAccount)
  );
}
function isDroidProxyStatus(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.appInstalled === 'boolean' &&
    typeof value.proxyRunning === 'boolean' &&
    typeof value.backendRunning === 'boolean' &&
    typeof value.loginBinaryAvailable === 'boolean' &&
    (value.loginInProgress === undefined || isDroidProxyProviderKey(value.loginInProgress)) &&
    (value.installInProgress === undefined || isDroidProxyInstallPhase(value.installInProgress)) &&
    (value.installUnavailable === undefined ||
      value.installUnavailable === 'unsupported-platform' ||
      value.installUnavailable === 'unsupported-arch') &&
    typeof value.metaContributorMode === 'boolean' &&
    typeof value.factoryModelCount === 'number' &&
    typeof value.factoryModelsInstalled === 'boolean' &&
    Array.isArray(value.providers) &&
    value.providers.every(isDroidProxyProviderState)
  );
}

function isSessionHistoryEntry(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, ['providerSessionId', 'title']) &&
    hasNumbers(value, ['modifiedTime', 'createdTime', 'messageCount'])
  );
}

function isBrowserState(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasStrings(value, ['browserSessionId', 'url', 'viewportMode']) &&
    isRecord(value.viewport) &&
    isRecord(value.scroll)
  );
}

function isSidebarRequest(value: unknown): boolean {
  if (!isRecord(value) || typeof value.requestId !== 'string') return false;
  if (!hasNumbers(value, ['expiresAt']) || !isRecord(value.query)) return false;
  const query = value.query;
  return (
    query.kind === 'rows' && (query.appSessionIds === undefined || stringArray(query.appSessionIds))
  );
}

function hasStrings(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof value[key] === 'string');
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isTurnRange(value: unknown): boolean {
  return (
    isRecord(value) &&
    nonNegativeSafeInteger(value.start) &&
    nonNegativeSafeInteger(value.end) &&
    value.start <= value.end
  );
}

function isTurnOutline(value: unknown): boolean {
  return (
    isRecord(value) &&
    nonNegativeSafeInteger(value.turnIndex) &&
    typeof value.promptEventId === 'string' &&
    typeof value.label === 'string' &&
    isOptionalString(value.reply) &&
    isFiniteNonNegativeNumber(value.startSeq) &&
    isFiniteNonNegativeNumber(value.endSeq) &&
    value.startSeq <= value.endSeq &&
    typeof value.estimatedHeightPx === 'number' &&
    Number.isFinite(value.estimatedHeightPx) &&
    value.estimatedHeightPx > 0 &&
    isFiniteNonNegativeNumber(value.promptLines) &&
    isFiniteNonNegativeNumber(value.replyLines) &&
    (value.hasWorkFold === undefined || typeof value.hasWorkFold === 'boolean')
  );
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isOptionalContextWindow(value: unknown): boolean {
  return value === undefined || value === 200000 || value === 1000000;
}

function isOptionalCanvasTools(value: unknown): boolean {
  return value === undefined || value === 'v2' || value === 'none';
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function isOptionalNonNegativeInteger(value: unknown): boolean {
  return value === undefined || nonNegativeSafeInteger(value);
}

function hasNumbers(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => typeof value[key] === 'number' && Number.isFinite(value[key]));
}

function stringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function recordArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(isRecord);
}

function progressArray(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isRecord(entry) && typeof entry.type === 'string' && typeof entry.timestamp === 'string',
    )
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEarlierSessionCounts(value: unknown): boolean {
  return (
    isRecord(value) && !Array.isArray(value) && Object.values(value).every(nonNegativeSafeInteger)
  );
}

function positiveSafeInteger(value: unknown): value is number {
  return nonNegativeSafeInteger(value) && value > 0;
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

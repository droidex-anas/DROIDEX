import type {
  BridgeRuntimeSnapshot,
  ChildSessionSummary,
  InterruptedSessionRecord,
  PermissionRequest,
  PersistenceRecovery,
  SecretCardEvent,
  SessionQuestion,
  SessionSummary,
} from '@droidex/protocol';

const EMPTY_RUNTIME = {
  mode: 'cli_auth' as const,
  droidPath: '',
  apiKeyConfigured: false,
};

export function emptyRuntimeSnapshot(
  runtime: BridgeRuntimeSnapshot['runtime'] = EMPTY_RUNTIME,
): BridgeRuntimeSnapshot {
  return {
    runtime,
    sessions: [],
    children: [],
    processes: {},
    persistence: { durable: true, hadUnflushedWork: false },
    interrupted: [],
    approvals: [],
    questions: [],
    secrets: [],
  };
}

export function buildRuntimeSnapshot(input: {
  runtime: BridgeRuntimeSnapshot['runtime'];
  sessions: readonly SessionSummary[];
  children: readonly ChildSessionSummary[];
  processes: BridgeRuntimeSnapshot['processes'];
  persistence: PersistenceRecovery;
  interrupted: readonly InterruptedSessionRecord[];
  approvals: PermissionRequest[];
  questions: SessionQuestion[];
  secrets: SecretCardEvent[];
}): BridgeRuntimeSnapshot {
  return {
    runtime: { ...input.runtime },
    sessions: [...input.sessions],
    children: [...input.children],
    processes: { ...input.processes },
    persistence: { ...input.persistence },
    interrupted: [...input.interrupted],
    approvals: input.approvals,
    questions: input.questions,
    secrets: input.secrets,
  };
}

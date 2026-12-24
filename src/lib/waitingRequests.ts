import type { PermissionKind } from '@droidex/protocol';
import type { AppState } from '../hooks/useStore';
import { notificationSnippet } from './finishNotifications';

/** Something an agent cannot go on without: an approval, an answer or a secret. */
export interface WaitingRequest {
  appSessionId: string;
  requestId: string;
  status: 'approval' | 'input' | 'plan';
  body: string;
}

export type WaitingSource = Pick<
  AppState,
  'pendingPermissions' | 'pendingQuestions' | 'pendingSecrets'
>;

// Names the kind of step, never the command or path, which could put them on a
// lock screen.
const APPROVAL: Record<PermissionKind, string> = {
  exec: 'Needs your approval to run a command.',
  edit: 'Needs your approval to change a file.',
  create: 'Needs your approval to create a file.',
  apply_patch: 'Needs your approval to change files.',
  mcp: 'Needs your approval to use a tool.',
  other: 'Needs your approval.',
  spec: 'The plan is ready for you to review.',
  mission_plan: 'The plan is ready for you to review.',
};

export function waitingRequests(state: WaitingSource): WaitingRequest[] {
  const permissions = Object.values(state.pendingPermissions).flatMap((list = []) =>
    list.map(({ appSessionId, requestId, kind }) => ({
      appSessionId,
      requestId,
      status:
        kind === 'spec' || kind === 'mission_plan' ? ('plan' as const) : ('approval' as const),
      body: APPROVAL[kind],
    })),
  );
  const questions = Object.values(state.pendingQuestions).flatMap((list = []) =>
    list.map(({ appSessionId, requestId, questions: asked }) => ({
      appSessionId,
      requestId,
      status: 'input' as const,
      body: notificationSnippet(asked[0]?.question ?? '') || 'Has a question for you.',
    })),
  );
  const secrets = Object.values(state.pendingSecrets).flatMap((list = []) =>
    list.map((card) => ({
      appSessionId: card.appSessionId,
      requestId: card.requestId,
      status: card.kind === 'run' ? ('approval' as const) : ('input' as const),
      body:
        card.kind === 'run'
          ? 'Needs your approval to run a command with a saved secret.'
          : `Asks for ${card.name}.`,
    })),
  );
  return [...permissions, ...questions, ...secrets];
}

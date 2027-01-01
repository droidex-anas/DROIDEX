import assert from 'node:assert/strict';

import {
  ToolConfirmationType,
  ToolUseBlockSchema,
  type RequestPermissionRequestParams,
} from '@factory/droid-sdk';

import type { ServerEvent } from '@droidex/protocol';
import { droidInteractionHandlers } from '../providers/droid/droidInteractions.js';
import {
  SessionInteractions,
  type InteractionLiveSession,
  type SessionInteractionsDependencies,
} from '../SessionInteractions.js';
import { sessionSummary } from './sessionSummaryFixture.js';

interface HarnessOptions extends Pick<
  SessionInteractionsDependencies,
  'requestOpened' | 'requestClosed' | 'requestAnswered'
> {
  autonomyUpdate?: Promise<boolean>;
  /** Holds the provider's switch out of planning until it resolves. */
  providerExit?: Promise<void>;
  rejectProviderUpdate?: boolean;
  throwSummaryUpdate?: boolean;
}

export function createInteractionsHarness(options: HarnessOptions = {}) {
  const emitted: ServerEvent[] = [];
  const errors: Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>[] = [];
  const trace: string[] = [];
  const liveSessions = new Map<string, InteractionLiveSession>();

  const addLiveSession = (appSessionId: string, providerSessionId = appSessionId) => {
    const liveSession: InteractionLiveSession = {
      session: {
        get autonomy() {
          return liveSession.summary.autonomy;
        },
      },
      summary: sessionSummary({
        appSessionId,
        providerSessionId,
        cwd: '/workspace',
        workspaceKind: 'folder',
      }),
    };
    liveSessions.set(appSessionId, liveSession);
    return liveSession;
  };
  const interactions = new SessionInteractions({
    getLiveSession: (id) =>
      [...liveSessions.values()].find(
        (liveSession) =>
          liveSession.summary.appSessionId === id || liveSession.summary.providerSessionId === id,
      ),
    setProviderSpecMode: (_id, spec) => {
      trace.push(spec ? 'provider:spec' : 'provider:auto');
      if (!spec && options.providerExit) return options.providerExit;
      return !spec && options.rejectProviderUpdate
        ? Promise.reject(new Error('provider rejected'))
        : Promise.resolve();
    },
    teammates: { isSaved: () => true, isConversation: () => true, isOwn: () => true },
    setAutonomy: (id, autonomy) => {
      const live = liveSessions.get(id);
      if (!live) return Promise.resolve(false);
      live.summary.autonomy = autonomy;
      return options.autonomyUpdate ?? Promise.resolve(true);
    },
    updateSummary: (id, patch) => {
      const liveSession = liveSessions.get(id);
      if (!liveSession) return;
      trace.push(`publish:${patch.interactionMode ?? patch.phase ?? ''}`);
      if (options.throwSummaryUpdate) throw new Error('summary persistence failed');
      Object.assign(liveSession.summary, patch);
    },
    emit: (event) => {
      emitted.push(event);
    },
    emitError: (error) => {
      trace.push(`error:${error.code ?? ''}`);
      errors.push(error);
    },
    recordOutcome: (id, toolUseId, outcome) => {
      trace.push(
        `outcome:${id}:${toolUseId}:${typeof outcome === 'string' ? outcome : 'answered'}`,
      );
    },
    sendAnswer: (id, message, fromUser) => {
      trace.push(`answer:${id}:${fromUser ? 'user' : 'chat'}:${message}`);
    },
    requestOpened: (...args) => options.requestOpened?.(...args),
    requestClosed: (...args) => options.requestClosed?.(...args),
    requestAnswered: (...args) => options.requestAnswered?.(...args),
  });
  const handlers = (ref: { id: string }) =>
    droidInteractionHandlers(ref, interactions.interactionsFor(ref));
  return {
    addLiveSession,
    askUserHandler: (ref: { id: string }) => handlers(ref).askUserHandler,
    emitted,
    errors,
    interactions,
    liveSessions,
    permissionHandler: (ref: { id: string }) => handlers(ref).permissionHandler,
    trace,
  };
}

export function permissionInput(
  toolUseId: string,
  command = 'pwd',
): RequestPermissionRequestParams & { sessionId: string } {
  return {
    sessionId: 'test-session',
    toolUses: [
      {
        toolUse: ToolUseBlockSchema.parse({
          type: 'tool_use',
          id: toolUseId,
          name: 'Bash',
          input: { command },
        }),
        confirmationType: ToolConfirmationType.Execute,
        details: {
          type: ToolConfirmationType.Execute,
          fullCommand: command,
          command,
        },
      },
    ],
    options: [],
  };
}

export function specApprovalInput(
  toolUseId: string,
): RequestPermissionRequestParams & { sessionId: string } {
  return {
    sessionId: 'test-session',
    toolUses: [
      {
        toolUse: ToolUseBlockSchema.parse({
          type: 'tool_use',
          id: toolUseId,
          name: 'ExitSpecMode',
          input: {},
        }),
        confirmationType: ToolConfirmationType.ExitSpecMode,
        details: { type: ToolConfirmationType.ExitSpecMode, plan: 'Run the reviewed plan.' },
      },
    ],
    options: [],
  };
}

export function approvalRequests(events: ServerEvent[]) {
  return events.filter(
    (event): event is Extract<ServerEvent, { type: 'approval.requested' }> =>
      event.type === 'approval.requested',
  );
}

export function latestApprovalRequest(events: ServerEvent[]) {
  const event = approvalRequests(events).at(-1);
  assert.ok(event);
  return event.request;
}

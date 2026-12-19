import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionSummary, SidebarRequest } from '@droidex/protocol';

import { withLocalStorageMap } from '../test/localStorage';
import { initialTabStrip } from '../features/tabs/tabStrip';
import { DEFAULT_SIDEBAR_PREFERENCES } from './sidebarActivity';
import { answerSidebarRequest } from './sidebarRequests';
import { updateSidebarPreferences } from './sidebarPreferences';
import { sessionSummary } from '../test/sessionSummary';

type SidebarState = Parameters<typeof answerSidebarRequest>[1];

const chat = (appSessionId: string, updatedAt = 100) =>
  sessionSummary(appSessionId, {
    title: `Chat ${appSessionId}`,
    cwd: '/workspace',
    autonomy: 'off',
    phase: 'completed',
    streaming: false,
    updatedAt,
  });

function sidebarState(sessions: SessionSummary[]): SidebarState {
  return {
    sessions: Object.fromEntries(sessions.map((session) => [session.appSessionId, session])),
    sessionOrder: sessions.map((session) => session.appSessionId),
    workspaceCwds: ['/workspace', '/empty-workspace'],
    chatMetadata: {},
    pendingPermissions: {},
    pendingQuestions: {},
    pendingSecrets: {},
    mainView: 'session',
    activeAppSessionId: null,
    sessionLastSeen: {},
    tabStrip: initialTabStrip(),
  };
}

function request(query: SidebarRequest['query']): SidebarRequest {
  return { requestId: 'request-1', expiresAt: Date.now() + 3_000, query };
}

// The preferences owner caches what it loaded, so each test starts it clean.
function withCleanPreferences(run: () => void): void {
  withLocalStorageMap({}, () => {
    updateSidebarPreferences({ ...DEFAULT_SIDEBAR_PREFERENCES, settled: {} });
    run();
  });
}

test('a request too close to expiring is not answered', () => {
  const result = answerSidebarRequest(
    { ...request({ kind: 'rows' }), expiresAt: Date.now() + 500 },
    sidebarState([chat('a')]),
  );
  assert.equal(result, null);
});

test('workspace discovery keeps sidebar folders whose paths differ only in case', (t) => {
  t.mock.getter(navigator, 'userAgent', () => 'Mozilla/5.0 (Macintosh)');
  withCleanPreferences(() => {
    const state = sidebarState([]);
    state.workspaceCwds = [
      '/Volumes/CaseSensitive/App',
      '/Volumes/CaseSensitive/app',
      '/Volumes/CaseSensitive/App/.worktrees/feature',
    ];
    const result = answerSidebarRequest(request({ kind: 'rows' }), state);
    assert.deepEqual(result?.workspaceFolders, [
      '/Volumes/CaseSensitive/App',
      '/Volumes/CaseSensitive/app',
    ]);
  });
});

test('rows are the chats the sidebar shows, with what each waits on', () => {
  withCleanPreferences(() => {
    const state = sidebarState([
      chat('lead'),
      { ...chat('legacy-thread'), projectThread: true },
      { ...chat('side'), lineage: { kind: 'side', sourceAppSessionId: 'lead', forkedAt: 2 } },
      { ...chat('worker'), projectTools: 'worker-1' },
      chat('archived'),
      chat('deleted'),
      chat('asking'),
    ]);
    state.chatMetadata = {
      archived: { archivedAt: 5 },
      deleted: { deletedAt: 5 },
      lead: { pinnedAt: 5, displayTitle: 'Payments' },
    };
    state.activeAppSessionId = 'lead';
    state.pendingPermissions = {
      lead: [
        {
          appSessionId: 'lead',
          requestId: 'permission-1',
          kind: 'exec',
          title: 'Run command',
          detail: 'pnpm test',
          canAlwaysAllow: true,
          raw: {},
        },
      ],
    };
    state.pendingQuestions = {
      asking: [
        {
          appSessionId: 'asking',
          requestId: 'question-1',
          questions: [
            {
              index: 0,
              question: 'Which API version?',
              options: [{ label: 'v2' }, { label: 'v3' }],
            },
          ],
        },
      ],
    };

    const result = answerSidebarRequest(request({ kind: 'rows' }), state);

    assert.ok(result?.kind === 'rows');
    assert.deepEqual(result.rows, [
      {
        appSessionId: 'lead',
        title: 'Payments',
        status: 'approval',
        label: 'Needs approval',
        unread: false,
        onScreen: true,
        pinned: true,
        permission: { title: 'Run command', detail: 'pnpm test' },
      },
      {
        appSessionId: 'asking',
        title: 'Chat asking',
        status: 'input',
        label: 'Needs input',
        unread: false,
        question: {
          requestId: 'question-1',
          questions: [
            {
              index: 0,
              question: 'Which API version?',
              options: [{ label: 'v2' }, { label: 'v3' }],
            },
          ],
        },
      },
    ]);
    assert.deepEqual(result.hidden, []);
    assert.deepEqual(result.workspaceFolders, ['/workspace', '/empty-workspace']);

    // Asked about by id, the chats it knows but hides are named; one it has not
    // loaded is in neither list.
    const scoped = answerSidebarRequest(
      request({ kind: 'rows', appSessionIds: ['archived', 'worker', 'unloaded', 'asking'] }),
      state,
    );
    assert.deepEqual(
      scoped?.rows.map((row) => row.appSessionId),
      ['asking'],
    );
    assert.deepEqual(scoped?.hidden, ['archived', 'worker']);
    assert.deepEqual(scoped?.workspaceFolders, []);
  });
});

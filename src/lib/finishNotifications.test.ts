import test from 'node:test';
import assert from 'node:assert/strict';
import { withLocalStorageMap } from '../test/localStorage';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import {
  collectFinishedSessions,
  decideFinishNotification,
  DEFAULT_FINISH_NOTIFICATION_SETTINGS,
  latestAssistantSnippet,
  loadFinishNotificationSettings,
  normalizeFinishNotificationSettings,
  notificationSnippet,
  saveFinishNotificationSettings,
} from './finishNotifications';
import { sessionSummary } from '../test/sessionSummary';
import { isAppInForeground } from './appFocus';

const session = (over: Partial<SessionSummary> = {}) =>
  sessionSummary('s1', { title: 'Refactor notifications', workspaceKind: 'none', ...over });

const textEvent = (text: string, over: Partial<TranscriptEvent> = {}): TranscriptEvent =>
  ({
    id: `e-${text.slice(0, 8)}`,
    appSessionId: 's1',
    sourceSessionId: 's1',
    role: 'primary',
    ts: 1,
    kind: 'text',
    text,
    ...over,
  }) as TranscriptEvent;

test('the notification body is the newest primary assistant text, trimmed and capped with an ellipsis', () => {
  assert.equal(notificationSnippet('  hello   world  '), 'hello world');
  assert.equal(
    notificationSnippet('## Done\n- **One** query in [`lines.ts`](src/lines.ts)'),
    'Done One query in lines.ts',
  );
  const long = 'word '.repeat(80);
  const snip = notificationSnippet(long, 40);
  assert.ok(snip.endsWith('…'));
  assert.ok(snip.length <= 40);
  assert.equal(notificationSnippet(''), '');

  // The body comes from the newest primary assistant text.
  const events = [
    textEvent('first answer'),
    { ...textEvent('thinking…'), kind: 'thinking' as const },
    textEvent('second answer is longer and wins'),
    textEvent('child only', { role: 'worker' }),
  ];
  assert.equal(latestAssistantSnippet(events), 'second answer is longer and wins');
  assert.equal(latestAssistantSnippet([]), '');
  assert.equal(latestAssistantSnippet(undefined), '');
});

test('decideFinishNotification respects settings and foreground gates and titles a failed phase', () => {
  const base = {
    session: session(),
    isActiveSession: false,
    assistantSnippet: 'Ship it.',
    appInForeground: false,
  };
  assert.equal(
    decideFinishNotification({
      ...base,
      settings: { ...DEFAULT_FINISH_NOTIFICATION_SETTINGS, enabled: false },
    }).kind,
    'skip',
  );
  assert.equal(
    decideFinishNotification({
      ...base,
      isActiveSession: true,
      settings: { ...DEFAULT_FINISH_NOTIFICATION_SETTINGS, notifyActiveSession: false },
    }).kind,
    'skip',
  );
  // In front, a card stands in for the banner, and never for a chat on screen.
  const inFront = { ...base, appInForeground: true };
  const settings = { ...DEFAULT_FINISH_NOTIFICATION_SETTINGS, enabled: false };
  assert.equal(decideFinishNotification({ ...inFront, settings }).kind, 'card');
  assert.equal(
    decideFinishNotification({ ...inFront, settings, isActiveSession: true }).kind,
    'skip',
  );
  assert.equal(
    decideFinishNotification({ ...inFront, settings: { ...settings, inApp: false } }).kind,
    'skip',
  );

  const ok = decideFinishNotification({
    ...base,
    settings: DEFAULT_FINISH_NOTIFICATION_SETTINGS,
  });
  assert.equal(ok.kind, 'banner');
  if (ok.kind === 'banner') {
    assert.equal(ok.title, 'Refactor notifications');
    assert.equal(ok.body, 'Ship it.');
    assert.equal(ok.silent, false);
  }

  const quiet = decideFinishNotification({
    ...base,
    settings: { ...DEFAULT_FINISH_NOTIFICATION_SETTINGS, playSound: false },
  });
  assert.equal(quiet.kind, 'banner');
  if (quiet.kind === 'banner') assert.equal(quiet.silent, true);

  const failed = decideFinishNotification({
    settings: DEFAULT_FINISH_NOTIFICATION_SETTINGS,
    session: session({ phase: 'failed', title: 'Broken turn' }),
    isActiveSession: false,
    assistantSnippet: '',
    appInForeground: false,
  });
  assert.equal(failed.kind, 'banner');
  if (failed.kind === 'banner') {
    assert.equal(failed.title, 'Broken turn');
    assert.match(failed.body, /Failed/);
  }
});

test('collectFinishedSessions only emits working→idle edges', () => {
  const live = session({
    appSessionId: 'live',
    phase: 'running',
    streaming: true,
  });
  // streaming=false is authoritative even when phase stays in-flight (#88).
  const done = session({ appSessionId: 'done', phase: 'running', streaming: false });
  const stickyPlan = session({
    appSessionId: 'mission',
    phase: 'planning',
    streaming: false,
  });
  const idle = session({ appSessionId: 'idle', phase: 'completed', streaming: false });

  const first = collectFinishedSessions({
    sessions: { live, done, stickyPlan, idle },
    previouslyWorking: new Set(['live', 'done', 'mission']),
  });
  assert.deepEqual(first.finished.map((s) => s.appSessionId).sort(), ['done', 'mission']);
  assert.deepEqual([...first.stillWorking], ['live']);

  const cold = collectFinishedSessions({
    sessions: { idle },
    previouslyWorking: new Set(),
  });
  assert.equal(cold.finished.length, 0);
});

test('side chats and Project workers raise no banner; a Project lead does', () => {
  const finished = (over: Partial<SessionSummary>) => ({
    ...over,
    phase: 'completed' as const,
    streaming: false,
  });
  const result = collectFinishedSessions({
    sessions: {
      side: session(
        finished({
          appSessionId: 'side',
          lineage: { kind: 'side', sourceAppSessionId: 'chat' },
        }),
      ),
      worker: session(finished({ appSessionId: 'worker', projectTools: 'worker-1' })),
      lead: session(finished({ appSessionId: 'lead', projectTools: 'lead-2' })),
    },
    previouslyWorking: new Set(['side', 'worker', 'lead']),
  });
  assert.deepEqual(
    result.finished.map((s) => s.appSessionId),
    ['lead'],
  );
});
test('isAppInForeground uses visibility and hasFocus', () => {
  assert.equal(isAppInForeground({ visibilityState: 'hidden', hasFocus: () => true }), false);
  assert.equal(isAppInForeground({ visibilityState: 'visible', hasFocus: () => false }), false);
  assert.equal(isAppInForeground({ visibilityState: 'visible', hasFocus: () => true }), true);
});

test('finish notification settings round-trip through localStorage', () => {
  withLocalStorageMap({}, () => {
    assert.deepEqual(loadFinishNotificationSettings(), DEFAULT_FINISH_NOTIFICATION_SETTINGS);
    const saved = saveFinishNotificationSettings({
      enabled: true,
      inApp: false,
      playSound: false,
      notifyActiveSession: false,
    });
    assert.equal(saved.playSound, false);
    assert.deepEqual(loadFinishNotificationSettings(), saved);
  });

  assert.deepEqual(normalizeFinishNotificationSettings({ enabled: 'nope', playSound: false }), {
    ...DEFAULT_FINISH_NOTIFICATION_SETTINGS,
    playSound: false,
  });
});

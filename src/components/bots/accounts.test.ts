import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotHarnessOption, BotQuotaLine, ProviderKind } from '@droidex/protocol';
import { makeSnapshot } from '../../features/bot/client.test-fixtures';
import {
  accountUsage,
  allow,
  firstToThink,
  shareReached,
  whyNotThinking,
  withLastReading,
} from './accounts';

const harness = (
  provider: ProviderKind,
  accounts: BotHarnessOption['logins'],
  thinks = true,
): BotHarnessOption => ({
  provider,
  logins: accounts,
  roles: [{ role: 'home', available: thinks, scope: '' }],
  models: [],
});
const MAIN = { provider: 'droid' } as const;
const ALT = { provider: 'droid', droidProfile: 'alt' } as const;
const HARNESSES = [
  harness('codex', [
    { login: { provider: 'codex' }, label: 'Codex', connected: false, reason: 'Sign in first.' },
  ]),
  harness('droid', [
    { login: MAIN, label: 'Droid Main', connected: true },
    { login: ALT, label: 'Droid Alt', connected: true },
  ]),
  harness('devin', [{ login: { provider: 'devin' }, label: 'Devin', connected: true }], false),
];

test('the bot thinks on the first account that is signed in and on', () => {
  assert.equal(whyNotThinking(HARNESSES, [], 'codex'), 'Sign in first.');
  assert.deepEqual(firstToThink(HARNESSES, allow([], [MAIN], false)), ALT);
  assert.equal(firstToThink(HARNESSES, allow([], [MAIN, ALT], false)), undefined);
});

test('a plan that is slow to read keeps its last reading until that starts over', () => {
  const login = { provider: 'grok' } as const;
  const shown = (quota: BotQuotaLine) => accountUsage({ customize: HARNESSES, quota: [quota] });
  const last = shown({ login, state: 'below', usedPercent: 56, resetsAt: 100 });
  const unread = shown({ login, state: 'stale' });
  assert.deepEqual(withLastReading(unread, last, 99), last);
  assert.deepEqual(withLastReading(unread, last, 100), unread);
});

test('it has stopped only when its own account is at your share of it', () => {
  const home = {
    ...makeSnapshot().home,
    settings: { login: { provider: 'claude' }, modelId: 'opus' },
  } as const;
  const other = { login: { provider: 'codex' }, state: 'at-line' } as const;
  const own = { login: { provider: 'claude' }, state: 'at-line' } as const;
  assert.equal(shareReached({ home, quota: [other, { ...own, state: 'below' }] }), undefined);
  assert.equal(shareReached({ home, quota: [other, own] }), own);
  // Which of Droid's two counts applies shows only once it waits.
  const droid = { ...home, settings: { login: MAIN, modelId: 'glm' } };
  const core = { login: MAIN, pool: 'core', state: 'at-line' } as const;
  assert.equal(shareReached({ home: droid, quota: [core] }), undefined);
  const waiting = { what: 'updates', reason: 'No room.', until: 1 } as const;
  assert.equal(shareReached({ home: { ...droid, waiting }, quota: [core] }), core);
});

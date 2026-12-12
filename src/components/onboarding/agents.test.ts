import assert from 'node:assert/strict';
import test from 'node:test';

import { HARNESS_CLI_PROVIDER_KINDS, type ProviderStatus } from '@droidex/protocol';
import {
  canStartChats,
  chosenAgents,
  harnessStatus,
  initialAgentPicks,
  installOptionFor,
  installOptions,
  nextToSetUp,
  startingAgent,
  type AgentStatus,
  type AgentStatuses,
} from './agents';

const install = { version: '1.0.0' };
const ready: AgentStatus = { state: 'ready', install, account: 'ada@example.com' };
const signIn: AgentStatus = { state: 'signin', install, canRun: false };
const missing: AgentStatus = { state: 'missing' };

function statuses(overrides: Partial<AgentStatuses>): AgentStatuses {
  return {
    droid: missing,
    ...(Object.fromEntries(
      HARNESS_CLI_PROVIDER_KINDS.map((provider) => [provider, missing]),
    ) as Record<(typeof HARNESS_CLI_PROVIDER_KINDS)[number], AgentStatus>),
    ...overrides,
  };
}

function providerStatus(overrides: Partial<ProviderStatus>): ProviderStatus {
  return { provider: 'claude', readiness: 'ready', models: [], ...overrides };
}

test('chosen agents default to Droid and the ones already signed in, until someone picks', () => {
  const found = statuses({ claude: ready, codex: signIn });
  assert.deepEqual(chosenAgents({}, found), ['droid', 'claude']);
  assert.deepEqual(chosenAgents({ droid: false, codex: true }, found), ['claude', 'codex']);
});

test('setup reruns start from the saved agent choices', () => {
  assert.deepEqual(initialAgentPicks(undefined), {});
  assert.deepEqual(initialAgentPicks(['droid', 'grok', 'copilot']), {
    droid: true,
    claude: false,
    codex: false,
    devin: false,
    opencode: false,
    grok: true,
    gemini: false,
    cursor: false,
    pi: false,
    amp: false,
    antigravity: false,
    copilot: true,
  });
});

test('setup moves to the next agent that needs a hand, wrapping round and passing skipped ones', () => {
  const chosen = ['droid', 'claude', 'codex'] as const;
  const found = statuses({ droid: signIn, claude: ready, codex: missing });
  assert.equal(nextToSetUp(chosen, found, null, []), 'droid');
  assert.equal(nextToSetUp(chosen, found, 'droid', []), 'codex');
  assert.equal(nextToSetUp(chosen, found, 'codex', []), 'droid');
  assert.equal(nextToSetUp(chosen, found, 'droid', ['codex']), 'droid');
  assert.equal(nextToSetUp(chosen, found, null, ['droid', 'codex']), null);
});

test('new chats start on the preferred agent only when it can run', () => {
  const chosen = ['droid', 'codex'] as const;
  assert.equal(startingAgent(chosen, statuses({ droid: ready, codex: ready }), 'codex'), 'codex');
  assert.equal(startingAgent(chosen, statuses({ droid: ready, codex: signIn }), 'codex'), 'droid');
  assert.equal(startingAgent(chosen, statuses({ claude: ready }), 'claude'), 'claude');
});

test('a harness with no account still asks for sign-in but can start chats', () => {
  const noAccount = harnessStatus(providerStatus({ version: '2.1.0' }), undefined);
  assert.deepEqual(noAccount, { state: 'signin', install: { version: '2.1.0' }, canRun: true });
  assert.equal(canStartChats(noAccount), true);

  const unauthenticated = harnessStatus(
    providerStatus({ readiness: 'unauthenticated' }),
    undefined,
  );
  assert.equal(canStartChats(unauthenticated), false);
  assert.deepEqual(harnessStatus(undefined, undefined), { state: 'checking' });
});

test('the picked installer stands while it is offered, else the first offered one', () => {
  const offered = installOptions('codex', ['script', 'brew', 'npm']);
  assert.deepEqual(
    offered.map((option) => option.channel),
    ['brew', 'npm'],
  );
  assert.equal(installOptionFor(offered, 'npm')?.channel, 'npm');
  assert.equal(installOptionFor(offered, 'script')?.channel, 'brew');
  assert.equal(installOptionFor([], 'brew'), null);
});

test('Windows installer channels reach the PowerShell-native harnesses', () => {
  for (const agent of ['grok', 'cursor', 'antigravity'] as const) {
    const offered = installOptions(agent, ['powershell', 'npm']);
    assert.deepEqual(
      offered.map((option) => option.channel),
      ['powershell'],
    );
    assert.match(offered[0]?.command ?? '', /^irm https:\/\//);
  }
});

test('OpenCode setup offers its documented installers', () => {
  const offered = installOptions('opencode', ['script', 'brew', 'npm']);
  assert.deepEqual(
    offered.map((option) => option.channel),
    ['script', 'npm', 'brew'],
  );
  assert.equal(offered[0]?.command, 'curl -fsSL https://opencode.ai/v2/install | bash');
  assert.equal(offered[1]?.command, 'npm install -g @opencode/cli');
  assert.equal(offered[2]?.command, 'brew install anomalyco/tap/opencode-v2');
});

test('Devin setup offers its own installers and requires the CLI login before starting', () => {
  const offered = installOptions('devin', ['script', 'brew', 'npm']);
  assert.deepEqual(
    offered.map((option) => option.channel),
    ['script', 'brew'],
  );
  assert.match(offered[0]?.command ?? '', /https:\/\/cli\.devin\.ai\/install\.sh/);
  assert.equal(offered[1]?.command, 'brew install --cask devin-cli');
  const signedOut = harnessStatus(
    providerStatus({ provider: 'devin', readiness: 'unauthenticated' }),
    undefined,
  );
  assert.equal(signedOut.state, 'signin');
  assert.equal(canStartChats(signedOut), false);
  const signedIn = harnessStatus(providerStatus({ provider: 'devin' }), undefined);
  assert.equal(signedIn.state, 'ready');
  assert.deepEqual(chosenAgents({}, statuses({ devin: signedIn })), ['droid', 'devin']);
  assert.equal(startingAgent(['devin'], statuses({ devin: signedIn }), 'devin'), 'devin');
  assert.deepEqual(installOptions('devin', []), []);
});

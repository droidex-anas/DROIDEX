import test from 'node:test';
import assert from 'node:assert/strict';
import { areSessionRowPropsEqual, type SessionRowProps } from './SidebarSessionRow';
import type { SessionSummary } from '@droidex/protocol';

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    appSessionId: 'sess-a',
    provider: 'droid',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: 'Build the thing',
    goal: '',
    cwd: '',
    autonomy: 'off',
    phase: 'completed',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  };
}

const NO_WORKSPACE: SessionRowProps['workspace'] = { kind: 'none' };

function makeProps(overrides: Partial<SessionRowProps> = {}): SessionRowProps {
  return {
    session: makeSession(),
    title: 'Build the thing',
    active: false,
    unread: false,
    running: false,
    agentsWorking: false,
    attention: null,
    needsYouCount: 0,
    activityStatus: 'ready',
    modelLabel: 'Model Alpha',
    workspace: NO_WORKSPACE,
    inbox: false,
    design: false,
    renaming: false,
    now: 5_000,
    onSelect: () => undefined,
    onOpenInTab: () => undefined,
    onMenu: () => undefined,
    onRenameCommit: () => undefined,
    onRenameCancel: () => undefined,
    onReply: () => undefined,
    ...overrides,
  };
}

// Stable callbacks shared across prop pairs so only the tested field differs.
const STABLE = {
  onSelect: () => undefined,
  onOpenInTab: () => undefined,
  onMenu: () => undefined,
  onRenameCommit: () => undefined,
  onRenameCancel: () => undefined,
  onReply: () => undefined,
};

test('areSessionRowPropsEqual ignores unrelated session updates', () => {
  const prev = makeProps({ session: makeSession(), ...STABLE });
  const next = makeProps({
    session: makeSession({ contextTokens: 500, tokensIn: 200, tokensOut: 300 }),
    ...STABLE,
  });
  assert.equal(areSessionRowPropsEqual(prev, next), true);
  // The harness title is not row-visible (the resolved `title` prop is), so a
  // title-only summary change must not re-render the row.
  const retitled = makeProps({ session: makeSession({ title: 'New generated' }), ...STABLE });
  assert.equal(areSessionRowPropsEqual(prev, retitled), true);
});

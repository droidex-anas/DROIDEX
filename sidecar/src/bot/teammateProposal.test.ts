import assert from 'node:assert/strict';
import test from 'node:test';
import { newTeammate, type SessionSummary, type Teammate } from '@droidex/protocol';
import type { TypedMessage } from '../library/learnedMemories.js';
import type { PreparedProposal } from '../teammates/TeammateChats.js';
import type { TeammateSaveInput } from '../teammates/teammateTools.js';
import { home, OLD_HOME, until } from './homeTestSupport.js';
import type { TeammateLookHost } from './teammateLook.js';
import { noChatsOrProjects } from './watchesTestSupport.js';

function ownChat(id: string, cwd: string, title: string): SessionSummary {
  return {
    appSessionId: id,
    provider: 'claude',
    providerSessionId: `prov-${id}`,
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title,
    goal: title,
    cwd,
    workspaceKind: 'folder',
    phase: 'completed',
    streaming: false,
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 100,
    updatedAt: 200.5,
    autonomy: 'high',
  };
}

function prepareDraft(
  draft: Omit<TeammateSaveInput, 'teammate' | 'start' | 'add'>,
  existing?: Teammate,
): Promise<PreparedProposal> {
  const base = existing ?? { ...newTeammate(), name: draft.name ?? 'Reviewer' };
  return Promise.resolve({
    proposed: {
      ...base,
      name: draft.name ?? base.name,
      about: draft.about ?? base.about,
      instructions: draft.instructions ?? base.instructions,
    },
  });
}

test('a stopped reading whose Bot turn lands late does not flip the offer card', async (t) => {
  const chatA = ownChat('chat-a', '/repo/app', 'Review PR 1');
  const typed: TypedMessage[] = [
    {
      appSessionId: 'chat-a',
      prompt: 'p1',
      ts: 10,
      text: 'Keep reviews terse and check edge cases.',
    },
  ];
  const teammateLook: TeammateLookHost = {
    ...noChatsOrProjects.teammateLook,
    chats: () => [chatA],
    isOwnChat: () => true,
    mayRead: () => true,
    history: () => ({
      typedMessages: () => Promise.resolve({ messages: typed, pending: false }),
    }),
  };
  const h = await home(t, { teammateLook });
  // Keep interrupt from immediately ending the turn so we simulate a late tool call from that turn.
  h.host.interrupt = () => Promise.resolve();
  await h.runtime.start();

  const served = h.runtime.serve(OLD_HOME, 'home');
  assert.ok(served.home);
  const created = await served.home.propose(
    {
      name: 'Reviewer',
      about: 'Reviews pull requests',
      instructions: 'Review code carefully.',
      chats: ['chat-a'],
    },
    prepareDraft,
  );
  const proposalId = String(created.proposal);

  await h.runtime.answerProposal(proposalId, 'setUp');
  await until(() => h.turns.length === 1);

  // User presses Stop while Bot's reading turn is still running.
  await h.runtime.answerProposal(proposalId, 'stop');
  const afterStop = h.service
    .readRecord()
    .conversation.find((message) => message.kind === 'proposal' && message.id === proposalId);
  assert.equal(afterStop?.kind === 'proposal' && afterStop.step, 'offer');

  // Bot's late answer to the stopped reading arrives before the turn settles.
  await assert.rejects(
    served.home.propose(
      {
        proposal: proposalId,
        habits: [{ text: 'Keep reviews terse.', chats: ['chat-a'] }],
      },
      prepareDraft,
    ),
    /stopped setting up/i,
  );

  const cardAfterLateCall = h.service
    .readRecord()
    .conversation.find((message) => message.kind === 'proposal' && message.id === proposalId);
  assert.equal(cardAfterLateCall?.kind === 'proposal' && cardAfterLateCall.step, 'offer');
  assert.deepEqual(cardAfterLateCall?.kind === 'proposal' ? cardAfterLateCall.habits : null, []);

  // Even if the user starts a second Set it up while turn 1 is still winding down, turn 1 cannot flip it.
  await h.runtime.answerProposal(proposalId, 'setUp');
  await assert.rejects(
    served.home.propose(
      {
        proposal: proposalId,
        habits: [{ text: 'Stale habit from turn 1.', chats: ['chat-a'] }],
      },
      prepareDraft,
    ),
    /stopped setting up/i,
  );

  // Ending turn 1 must not revert the new reading back to offer; turn 2 then tailors it cleanly.
  h.turns[0].end();
  await until(() => h.turns.length === 2);
  const secondResult = await served.home.propose(
    {
      proposal: proposalId,
      habits: [{ text: 'Check edge cases first.', chats: ['chat-a'] }],
    },
    prepareDraft,
  );
  assert.equal(secondResult.step, 'ready');
  h.turns[1].end();
  await until(() => !h.service.readRecord().home.busy);
});

test('a restart during reading returns the card to offer and drops the stale reading note', async (t) => {
  const chatA = ownChat('chat-a', '/repo/app', 'Review PR 1');
  const teammateLook: TeammateLookHost = {
    ...noChatsOrProjects.teammateLook,
    chats: () => [chatA],
    isOwnChat: () => true,
    mayRead: () => true,
    history: () => ({
      typedMessages: () =>
        Promise.resolve({
          messages: [{ appSessionId: 'chat-a', prompt: 'p1', ts: 10, text: 'Focus on races.' }],
          pending: false,
        }),
    }),
  };

  const first = await home(t, { teammateLook });
  await first.runtime.start();
  const served = first.runtime.serve(OLD_HOME, 'home');
  assert.ok(served.home);
  const created = await served.home.propose(
    {
      name: 'Reviewer',
      about: 'Reviews pull requests',
      instructions: 'Review code carefully.',
      chats: ['chat-a'],
    },
    prepareDraft,
  );
  const proposalId = String(created.proposal);

  await first.runtime.answerProposal(proposalId, 'setUp');
  await until(() => first.turns.length === 1);
  // Simulate DROIDEX closing mid-reading: stop runtime without ending the turn.
  first.runtime.stop();
  await first.service.idle();

  const second = await home(t, { directory: first.directory, teammateLook });
  await second.runtime.start();

  const record = second.service.readRecord();
  const card = record.conversation.find(
    (message) => message.kind === 'proposal' && message.id === proposalId,
  );
  assert.equal(card?.kind === 'proposal' && card.step, 'offer');
  assert.equal(record.proposalReading, undefined);
  assert.ok(
    !record.inbox.some(({ key }) => key?.startsWith('proposal-reading:')),
    'stale reading inbox item should be dropped on restart',
  );
});

test('chats in folders the user left out of Suggestions are never attached or read', async (t) => {
  const allowed = ownChat('chat-ok', '/repo/allowed', 'Review API');
  const folderless: SessionSummary = {
    ...ownChat('chat-none', '', 'Quick review'),
    workspaceKind: 'none',
  };
  const excluded = ownChat('chat-private', '/repo/private', 'Secret review');
  let allowPrivate = false;
  const readSessionIds: string[] = [];

  const teammateLook: TeammateLookHost = {
    ...noChatsOrProjects.teammateLook,
    chats: () => [allowed, folderless, excluded],
    isOwnChat: () => true,
    mayRead: (cwd) => cwd === '/repo/allowed' || (allowPrivate && cwd === '/repo/private'),
    history: () => ({
      typedMessages: (wanted) => {
        for (const { appSessionId } of wanted) readSessionIds.push(appSessionId);
        return Promise.resolve({
          messages: wanted.map(({ appSessionId }) => ({
            appSessionId,
            prompt: 'p1',
            ts: 10,
            text:
              appSessionId === 'chat-private'
                ? 'PRIVATE WORDS NEVER TO BE READ'
                : appSessionId === 'chat-none'
                  ? 'Flag risky migrations.'
                  : 'Keep PR comments short.',
          })),
          pending: false,
        });
      },
    }),
  };

  const h = await home(t, { teammateLook });
  await h.runtime.start();
  const served = h.runtime.serve(OLD_HOME, 'home');
  assert.ok(served.home);

  // 1. Offering with only left-out chats is refused directly.
  await assert.rejects(
    served.home.propose(
      {
        name: 'Reviewer',
        about: 'Reviews pull requests',
        instructions: 'Review code carefully.',
        chats: ['chat-private'],
      },
      prepareDraft,
    ),
    /left out of Suggestions/i,
  );

  // 2. Offering with a mix of readable (including folderless) and left-out chats keeps only
  //    the readable ones and names the refused ids in the result.
  const partial = await served.home.propose(
    {
      name: 'Reviewer',
      about: 'Reviews pull requests',
      instructions: 'Review code carefully.',
      chats: ['chat-ok', 'chat-none', 'chat-private'],
    },
    prepareDraft,
  );
  const proposalId = String(partial.proposal);
  assert.deepEqual(partial.refusedChats, ['chat-private']);
  assert.match(String(partial.note), /chat-private/);
  const partialCard = h.service
    .readRecord()
    .conversation.find((m) => m.kind === 'proposal' && m.id === proposalId);
  assert.ok(partialCard?.kind === 'proposal');
  assert.deepEqual(
    partialCard.chats.map(({ id }) => id),
    ['chat-ok', 'chat-none'],
  );

  // 3. If a folder was allowed when the offer was updated, then left out before Set it up,
  //    Set it up re-checks mayRead and reads allowed + folderless chats only.
  allowPrivate = true;
  await served.home.propose(
    {
      proposal: proposalId,
      name: 'Reviewer',
      about: 'Reviews pull requests',
      instructions: 'Review code carefully.',
      chats: ['chat-ok', 'chat-none', 'chat-private'],
    },
    prepareDraft,
  );
  allowPrivate = false;

  await h.runtime.answerProposal(proposalId, 'setUp');
  await until(() => h.turns.length === 1);

  assert.deepEqual(readSessionIds, ['chat-ok', 'chat-none']);
  assert.doesNotMatch(h.turns[0].prompt, /PRIVATE WORDS/);
  assert.match(h.turns[0].prompt, /Keep PR comments short/);
  assert.match(h.turns[0].prompt, /Flag risky migrations/);

  h.turns[0].end();
  await until(() => !h.service.readRecord().home.busy);
});

test('add: true saves directly in the added state; undo works only until the teammate has a chat', async (t) => {
  const saved: Teammate[] = [];
  const removed: string[] = [];
  const teammateChats: SessionSummary[] = [];
  const h = await home(t, {
    teammateLook: { ...noChatsOrProjects.teammateLook, chats: () => teammateChats },
    teammates: {
      ...noChatsOrProjects.teammates,
      list: () => saved,
      remove: (id) => {
        removed.push(id);
        return Promise.resolve();
      },
    },
  });
  const served = h.runtime.serve(OLD_HOME, 'home');
  assert.ok(served.home);

  const first = await served.home.propose(
    { name: 'Reviewer', about: 'Reviews PRs', instructions: 'Check bugs.', add: true },
    prepareDraft,
    (teammate) => {
      saved.push(teammate);
      return Promise.resolve();
    },
  );
  assert.equal(first.saved, 'added');
  assert.equal(first.step, 'added');
  assert.match(String(first.next), /NO_MESSAGE/);

  await h.runtime.answerProposal(String(first.proposal), 'undo');
  assert.deepEqual(removed, [saved[0].id]);
  assert.ok(
    h.service.readRecord().inbox.some((item) => item.text.includes('undid adding Reviewer')),
  );

  // Once the teammate has a chat (written to or worked), Undo is refused.
  const second = await served.home.propose(
    { name: 'Triager', about: 'Triages bugs', instructions: 'Sort bugs.', add: true },
    prepareDraft,
    (teammate) => {
      saved.push(teammate);
      return Promise.resolve();
    },
  );
  teammateChats.push({
    ...ownChat('tm-chat-1', '/repo/app', 'Triager'),
    teammate: { id: saved[1].id, name: saved[1].name, look: saved[1].look, own: true },
  });
  await assert.rejects(
    h.runtime.answerProposal(String(second.proposal), 'undo'),
    /already been used/,
  );
  assert.equal(removed.length, 1);
});

test('a second offer quietly closes the older open one and stops its reading without a 30-day pause', async (t) => {
  const chatA = ownChat('chat-a', '/repo/app', 'Triage bugs');
  let interrupted = 0;
  const lookHost: TeammateLookHost = {
    ...noChatsOrProjects.teammateLook,
    chats: () => [chatA],
    isOwnChat: () => true,
    mayRead: () => true,
    history: () => ({
      typedMessages: () =>
        Promise.resolve({
          messages: [{ appSessionId: 'chat-a', prompt: 'p1', ts: 10, text: 'Keep triage short.' }],
          pending: false,
        }),
    }),
  };
  const h = await home(t, { teammateLook: lookHost });
  h.host.interrupt = () => {
    interrupted += 1;
    return Promise.resolve();
  };
  await h.runtime.start();
  const served = h.runtime.serve(OLD_HOME, 'home');
  assert.ok(served.home);

  const first = await served.home.propose(
    { name: 'Triager', about: 'Triages bugs', instructions: 'Triage.', chats: ['chat-a'] },
    prepareDraft,
  );
  await h.runtime.answerProposal(String(first.proposal), 'setUp');
  await until(() => h.turns.length === 1);

  const second = await served.home.propose(
    { name: 'Writer', about: 'Writes docs', instructions: 'Write clearly.' },
    prepareDraft,
  );
  assert.equal(second.step, 'ready');
  assert.match(String(second.next), /NO_MESSAGE/);
  assert.equal(interrupted, 1);

  const record = h.service.readRecord();
  const older = record.conversation.find((m) => m.kind === 'proposal' && m.id === first.proposal);
  assert.ok(older?.kind === 'proposal');
  assert.equal(older.step, 'declined');
  assert.equal(record.proposalReading, undefined);
  assert.equal(record.teammateLook?.declined.length ?? 0, 0);

  h.turns[0].end();
  await until(() => !h.service.readRecord().home.busy);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentTurnCompletionReason, StreamStateTracker } from '@factory/droid-sdk/node';
import { completeTurnFromNotification, DroidTurn } from './DroidTurn.js';
import { parseSessionLineEvents } from './sessionTranscriptParser.js';

test('steering accepts paths inside reports and refuses only a leading slash command', async () => {
  const turn = new DroidTurn('provider');
  const pushed: string[] = [];
  const sendSteer = async ({ text, messageId }: { text: string; messageId: string }) => {
    pushed.push(text);
    const [replayed] = parseSessionLineEvents('app', 'provider', 'primary', {
      type: 'message',
      id: messageId,
      message: { role: 'user', content: [{ type: 'text', text }] },
    });
    assert.equal(replayed.steered, true, 'Droid must retain the steer marker on replay');
    turn.observe({ type: 'create_message', message: { role: 'user', id: messageId } });
    turn.observeMainEvent({
      type: 'user',
      message: {
        id: messageId,
        role: 'user',
        createdAt: 0,
        updatedAt: 0,
        content: [{ type: 'text', text }],
      },
    });
  };
  for (const text of [
    'I ran `ls /` and checked /workspace.',
    'please /broken-skill',
    'please\n/command',
  ])
    assert.equal(await turn.steer(sendSteer, text, text), true);
  assert.equal(await turn.steer(sendSteer, '  /command', 'slash'), false);
  assert.equal(pushed.length, 3);
  turn.stop();
});

test('stop after a Droid steer echo leaves delivery unconfirmed', async () => {
  const turn = new DroidTurn('provider');
  const delivered = turn.steer(
    async ({ messageId }) => {
      turn.observe({ type: 'create_message', message: { role: 'user', id: messageId } });
    },
    'follow up',
    'follow-up',
  );

  turn.stop();
  assert.equal(await delivered, 'unconfirmed');
});

test('withdrawSteer cancels a queued steer, deduplicates retries, and stays honest on refusal', async () => {
  const turn = new DroidTurn('provider');
  const delivered = turn.steer(async () => undefined, 'cancel me', 's1');

  let deleteCalls = 0;
  let finishDelete: ((removed: boolean) => void) | undefined;
  const deleteQueued = (messageId: string) => {
    deleteCalls += 1;
    assert.equal(messageId, 'droidex-steer-s1');
    return new Promise<boolean>((resolve) => {
      finishDelete = resolve;
    });
  };

  // Concurrent withdrawals share one delete RPC.
  const first = turn.withdrawSteer('s1', deleteQueued);
  const retry = turn.withdrawSteer('s1', deleteQueued);
  assert.equal(deleteCalls, 1);

  // Even if user_message_settled(deleted) arrives ahead of the RPC answer, both
  // steer() and withdrawSteer() agree on 'withdrawn' / true.
  turn.observe({
    type: 'user_message_settled',
    requestId: 'droidex-steer-s1',
    turnId: 'droidex-steer-s1',
    cause: 'deleted',
  });
  finishDelete?.(true);
  assert.equal(await first, true);
  assert.equal(await retry, true);
  assert.equal(await delivered, 'withdrawn');

  // A refused withdrawal must not claim a later discard as 'withdrawn'.
  const kept = turn.steer(async () => undefined, 'too late', 's2');
  assert.equal(await turn.withdrawSteer('s2', async () => false), false);
  turn.observe({
    type: 'queued_message_handed_back',
    requestId: 'droidex-steer-s2',
    text: 'too late',
  });
  assert.equal(await kept, false);

  turn.stop();
});

test('scoped hand-back and drainedRequestIds settle only the named steer', async () => {
  const turn = new DroidTurn('provider');
  const first = turn.steer(async () => undefined, 'one', 'one');
  const second = turn.steer(async () => undefined, 'two', 'two');

  // Empty drainedRequestIds is the legacy copy of queued_message_handed_back and must be ignored.
  turn.observe({ type: 'queued_messages_discarded', drainedRequestIds: [], text: '' });
  turn.observe({
    type: 'queued_messages_discarded',
    drainedRequestIds: ['droidex-steer-one'],
    text: 'one',
  });
  assert.equal(await first, false);

  // The second steer is still pending and can still be delivered normally.
  turn.observe({ type: 'create_message', message: { role: 'user', id: 'droidex-steer-two' } });
  turn.observeMainEvent({
    type: 'user',
    message: {
      id: 'droidex-steer-two',
      role: 'user',
      createdAt: 0,
      updatedAt: 0,
      content: [{ type: 'text', text: 'two' }],
    },
  });
  assert.equal(await second, true);
  turn.stop();
});

test('completeTurnFromNotification accepts every SDK AgentTurnCompletionReason value', () => {
  for (const reason of Object.values(AgentTurnCompletionReason)) {
    const tracker = new StreamStateTracker({ sessionId: 's', startedAt: 0 });
    const result = completeTurnFromNotification(
      tracker,
      { type: 'agent_turn_completed', turnId: 't1', reason, turnAssistantMessageCount: 1 },
      't1',
    );
    assert.ok(result, `expected completion result for reason ${reason}`);
    assert.equal(result.type, 'result');
  }
  const tracker = new StreamStateTracker({ sessionId: 's', startedAt: 0 });
  assert.equal(
    completeTurnFromNotification(
      tracker,
      { type: 'agent_turn_completed', turnId: 't1', reason: 'not_a_real_reason' },
      't1',
    ),
    undefined,
  );
});

test('discard or hand-back while withdrawSteer is in flight reports false rather than withdrawn', async () => {
  const turn = new DroidTurn('provider');
  const steerA = turn.steer(async () => undefined, 'drained', 'a');
  let finishDeleteA: ((removed: boolean) => void) | undefined;
  const withdrawA = turn.withdrawSteer(
    'a',
    () =>
      new Promise<boolean>((resolve) => {
        finishDeleteA = resolve;
      }),
  );
  turn.observe({
    type: 'queued_messages_discarded',
    drainedRequestIds: ['droidex-steer-a'],
    text: 'drained',
  });
  finishDeleteA?.(false);
  assert.equal(await steerA, false);
  assert.equal(await withdrawA, false);

  const steerB = turn.steer(async () => undefined, 'handed back', 'b');
  let finishDeleteB: ((removed: boolean) => void) | undefined;
  const withdrawB = turn.withdrawSteer(
    'b',
    () =>
      new Promise<boolean>((resolve) => {
        finishDeleteB = resolve;
      }),
  );
  turn.observe({
    type: 'queued_message_handed_back',
    requestId: 'droidex-steer-b',
    text: 'handed back',
  });
  finishDeleteB?.(false);
  assert.equal(await steerB, false);
  assert.equal(await withdrawB, false);

  turn.stop();
});

test('an unstarted agent_turn_completed settles only the named steer without duplicating output or ending the foreground turn', async () => {
  const turn = new DroidTurn('provider');
  turn.observe({ type: 'droid_working_state_changed', newState: 'streaming_assistant_message' });
  const rejected = turn.steer(async () => undefined, 'too late', 's-unstarted');

  turn.observe({
    type: 'agent_turn_completed',
    turnId: 'droidex-steer-s-unstarted',
    reason: AgentTurnCompletionReason.PromptRejected,
    unstarted: true,
  });
  assert.equal(await rejected, false);

  // Subsequent foreground output belongs to the main stream and must not be
  // duplicated into the tail.
  turn.observe({
    type: 'assistant_text_delta',
    messageId: 'm1',
    blockIndex: 0,
    textDelta: 'still foreground',
  });
  turn.observe({
    type: 'agent_turn_completed',
    turnId: 'main-turn',
    reason: AgentTurnCompletionReason.Completed,
  });

  const tailEvents: unknown[] = [];
  for await (const event of turn.streamTail()) tailEvents.push(event);
  assert.deepEqual(tailEvents, []);
});

test('withdrawSteer preserves a daemon removed: true confirmation even if Stop ran while the delete RPC was in flight', async () => {
  const turn = new DroidTurn('provider');
  const steer = turn.steer(async () => undefined, 'restore me', 'race-stop');
  let resolveDelete: ((removed: boolean) => void) | undefined;
  const withdrawing = turn.withdrawSteer(
    'race-stop',
    () =>
      new Promise<boolean>((resolve) => {
        resolveDelete = resolve;
      }),
  );

  // Stop clears local deliveries before the daemon answers.
  turn.stop();
  assert.equal(await steer, false);

  resolveDelete?.(true);
  assert.equal(await withdrawing, true);
});

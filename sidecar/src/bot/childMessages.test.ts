import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BotHomeHost } from './BotRuntime.js';
import { isDone, lastDelivery } from './childDeliveries.js';
import { messageChild, type ChildMessageInput } from './childMessages.js';
import { childToolHandlers } from './childTools.js';
import { chat, child, seeded } from './decisionsTestSupport.js';
import { createWaiter, fakeHost } from './watchesTestSupport.js';

const busy: BotHomeHost['deliver'] = () =>
  Promise.resolve({ status: 'busy' as const, retryOn: 'target' as const });

/** Home's messages to a child whose turn runs for as long as `change` leaves it so. */
async function atWork(t: Parameters<typeof seeded>[0], change: Partial<BotHomeHost>) {
  const { progressed, waitFor } = createWaiter();
  const { service } = await seeded(t, undefined, progressed);
  const { host } = fakeHost(() => undefined);
  let turn = 0;
  const context = {
    service,
    host: { ...host, deliver: busy, ...change },
    requireCurrent: () => undefined,
  };
  const send = (when?: ChildMessageInput['when']) => {
    turn += 1;
    return messageChild(context, `turn-${String(turn)}`, { chat, text: 'Rebase first.', when });
  };
  const inbox = () => service.readRecord().inbox.map(({ text }) => text);
  return { service, send, inbox, waitFor };
}

test('a child at work gets a message in its running turn, unless it is to wait for the end', async (t) => {
  let steers = 0;
  let isBusy = true;
  const { host } = fakeHost(() => undefined);
  const { service, send } = await atWork(t, {
    deliver: (...delivery) => {
      const answer = isBusy ? busy(...delivery) : host.deliver(...delivery);
      isBusy = !isBusy;
      return answer;
    },
    steer: () => {
      steers += 1;
      return Promise.resolve('taken');
    },
  });

  assert.equal((await send('after-turn')).state, 'delivered');
  assert.equal(steers, 0);
  const queued = lastDelivery(service, chat);
  assert.equal((await send()).state, 'delivered');
  assert.equal(steers, 1);
  // The child's next report answers what its turn just took.
  assert.notEqual(lastDelivery(service, chat)?.actionId, queued?.actionId);
});

test("the user's Stop drops a message that waits, and Home hears it did not arrive", async (t) => {
  let stops = 0;
  const { service, send, inbox, waitFor } = await atWork(t, { stopCount: () => stops });

  const sent = await send();
  assert.equal(sent.state, 'queued');
  assert.deepEqual(inbox(), []);
  stops += 1;
  await waitFor(() => inbox().length > 0);
  assert.match(inbox()[0], /did not arrive\. The user stopped its turn/);
  assert.equal(service.readRecord().inbox[0].commitmentId, child.commitmentId);
});

test('a report does not answer the message that cut its turn short', async (t) => {
  let isBusy = true;
  const { host } = fakeHost(() => undefined);
  const { service, send } = await atWork(t, {
    deliver: (...delivery) => (isBusy ? busy(...delivery) : host.deliver(...delivery)),
    interrupt: () => {
      isBusy = false;
      return Promise.resolve();
    },
  });
  let found: () => void = () => undefined;
  const unused = () => Promise.reject(new Error('Nothing asks for this.'));
  const { report } = childToolHandlers({
    service,
    child,
    watches: {
      findPr: () => new Promise<void>((resolve) => (found = resolve)),
      readEvidencePr: unused,
      replyOnPr: unused,
    },
    requireCurrent: () => undefined,
    checkWorkspace: () => Promise.resolve(),
    requireDispatch: () => undefined,
    wake: () => undefined,
  });
  const reported = report({ status: 'done', summary: 'Built.', next: 'Check it.' });
  assert.equal((await send('now')).state, 'delivered');
  found();
  await reported;
  assert.equal(isDone(service.readRecord().intents, chat), false);
});

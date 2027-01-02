import assert from 'node:assert/strict';
import test from 'node:test';
import { addressees, newTeammate } from '@droidex/protocol';
import type { TeammateAnswer } from '../teammates/TeammateAsks.js';
import { homeCheckpoint } from './homeCheckpoint.js';
import { home, until } from './homeTestSupport.js';
import { userWords } from './homeConversation.js';

const triager = { ...newTeammate(), id: 'triager', name: 'Triager' };
const moss = { ...newTeammate(), id: 'moss', name: 'Moss' };

/** Bot with teammates whose answers and failures a test drives. */
async function groupChat(
  t: Parameters<typeof home>[0],
  { failFor = new Set<string>() }: { failFor?: ReadonlySet<string> } = {},
) {
  const asked: { id: string; teammate: string; prompt: string }[] = [];
  const atWork = new Set<string>();
  let tell: ((answer: TeammateAnswer) => Promise<void>) | undefined;
  const roster = [triager, moss];
  const bot = await home(t, {
    teammates: {
      list: () => roster,
      remove: () => Promise.resolve(),
      ask: (ask, teammate, prompt) => {
        asked.push({ id: ask, teammate: teammate.id, prompt });
        if (failFor.has(teammate.id))
          return Promise.reject(new Error(`${teammate.name} was removed.`));
        atWork.add(teammate.id);
        return Promise.resolve();
      },
      onAnswer: (listener) => {
        tell = listener;
      },
      atWork: () => atWork,
      pendingAsks: () => new Set(),
    },
  });
  const answer = async (
    ask: string,
    text: string,
    who: typeof triager = triager,
    failed?: true,
  ) => {
    atWork.delete(who.id);
    await tell?.({
      id: ask,
      teammate: { id: who.id, name: who.name, look: who.look },
      chat: `chat:${who.id}`,
      text,
      ...(failed && { failed }),
    });
  };
  const shown = () =>
    bot.service.readRecord().conversation.flatMap((one) => (one.kind === 'divider' ? [] : [one]));
  return { ...bot, asked, atWork, answer, shown };
}

test('a message to a teammate wakes no Bot and gives it no consent, and it hears of both sides later', async (t) => {
  const { service, runtime, turns, asked, answer, shown } = await groupChat(t);
  await runtime.setPaused(true);
  await runtime.send('@triager yes, delete the old branches');
  await until(() => asked.length === 1);
  assert.deepEqual(service.readRecord().home.teammates, [triager.id]);
  await answer(asked[0].id, 'Deleted three.');
  await answer(asked[0].id, 'Deleted three.');
  await runtime.setPaused(false);
  assert.deepEqual(
    shown().map(({ kind }) => kind),
    ['user', 'teammate'],
    'an answer offered twice shows once',
  );
  assert.deepEqual(service.readRecord().home.teammates, []);
  assert.equal(turns.length, 0);
  assert.equal(runtime.wakesDue(), 0);
  assert.throws(() => userWords(service.readRecord(), 'yes, delete the old branches'));

  await runtime.send('What did it do?');
  await until(() => turns.length === 1);
  const [{ prompt }] = turns;
  assert.match(prompt, /<droidex>[^]*yes, delete the old branches[^]*Deleted three[^]*<\/droidex>/);
  assert.match(prompt, /<\/droidex>\n\nWhat did it do\?$/);
});

test('leading tag group asks each saved teammate once, answers arrive in order, and later tags stay Bot', async (t) => {
  assert.deepEqual(
    addressees('@Triager and @Moss, @triager each write a line', [triager, moss]).map((x) => x.id),
    [triager.id, moss.id],
  );
  assert.deepEqual(
    addressees('> earlier\n\n@Moss & @Triager check this', [triager, moss]).map((x) => x.id),
    [moss.id, triager.id],
  );
  assert.deepEqual(addressees('Ask @Triager and @Moss about rain', [triager, moss]), []);
  assert.deepEqual(
    addressees('@Triager ask @Moss about rain', [triager, moss]).map((x) => x.id),
    [triager.id],
  );

  const { service, runtime, turns, asked, answer, shown } = await groupChat(t);
  await runtime.send('@Triager and @Moss each write a sentence about rain.');
  await until(() => asked.length === 2);
  assert.deepEqual(
    asked.map(({ teammate }) => teammate),
    [triager.id, moss.id],
  );
  assert.deepEqual(service.readRecord().home.teammates, [triager.id, moss.id]);

  // Moss answers first; Triager stays at work until it answers too.
  await answer(asked[1].id, 'Rain taps on the tin roof.', moss);
  assert.deepEqual(service.readRecord().home.teammates, [triager.id]);
  await answer(asked[0].id, 'Cold rain pools along the curb.', triager);
  assert.deepEqual(service.readRecord().home.teammates, []);

  assert.deepEqual(
    shown().map((one) => (one.kind === 'teammate' ? `${one.kind}:${one.teammate.id}` : one.kind)),
    ['user', `teammate:${moss.id}`, `teammate:${triager.id}`],
  );
  const [userMsg] = shown();
  assert.equal(userMsg.kind, 'user');
  assert.deepEqual(userMsg.to, [triager.id, moss.id]);
  assert.equal(userMsg.delivery, 'delivered');
  assert.equal(turns.length, 0);

  // Hand-over checkpoint names teammates plural and carries both answers.
  const checkpoint = homeCheckpoint(service.readRecord()) ?? '';
  assert.match(checkpoint, /User, to teammates and not to you:/);
  assert.match(checkpoint, /Their teammate Moss: Rain taps on the tin roof\./);
  assert.match(checkpoint, /Their teammate Triager: Cold rain pools along the curb\./);

  // Bot hears both answers quietly on its next turn without stale "answers by itself" notes.
  await runtime.send('Which one was better?');
  await until(() => turns.length === 1);
  const [{ prompt }] = turns;
  assert.match(prompt, /Moss answered: "Rain taps on the tin roof\."/);
  assert.match(prompt, /Triager answered: "Cold rain pools along the curb\."/);
  assert.doesNotMatch(prompt, /answers here by itself/);
});

test('when one tagged teammate cannot be reached, the other still answers and delivery stays delivered', async (t) => {
  const { service, runtime, asked, answer, shown } = await groupChat(t, {
    failFor: new Set([triager.id]),
  });
  await runtime.send('@Triager and @Moss each write a line.');
  await until(() => asked.length === 2);
  await until(() => shown().some((one) => one.kind === 'teammate' && one.failed));
  assert.deepEqual(service.readRecord().home.teammates, [moss.id]);

  await answer(asked[1].id, 'Soft rain at dusk.', moss);
  assert.deepEqual(service.readRecord().home.teammates, []);

  const messages = shown();
  assert.equal(messages[0].kind, 'user');
  assert.equal(messages[0].delivery, 'delivered');
  assert.deepEqual(
    messages
      .filter((one) => one.kind === 'teammate')
      .map((one) => ({ who: one.teammate.id, failed: Boolean(one.failed) })),
    [
      { who: triager.id, failed: true },
      { who: moss.id, failed: false },
    ],
  );
});

test('Bot goes on once a teammate answers what Bot asked it', async (t) => {
  const { turns, answer } = await groupChat(t);
  await answer('an-ask-of-its-own', 'Two are real.');
  await until(() => turns.length === 1);
  assert.match(turns[0].prompt, /Two are real/);
});

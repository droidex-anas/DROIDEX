import assert from 'node:assert/strict';
import test from 'node:test';
import { CHIPS, respond, typingMs, type Beat, type ScriptEvent } from './botScript';
import { BROWSE_CHIP, FIX_CHIP, JOBS } from './workFlows';

const textsOf = (beats: Beat[]): string[] =>
  beats.flatMap((beat) =>
    beat.type === 'say' && beat.item.kind === 'text' ? [beat.item.text] : [],
  );
const kindsOf = (beats: Beat[]): string[] =>
  beats.flatMap((beat) => (beat.type === 'say' ? [beat.item.kind] : []));
const send = (text: string, policy: 'ask' | 'always' = 'ask') =>
  respond({ type: 'send', text, policy });

test('typingMs grows with the message and caps', () => {
  assert.equal(typingMs(''), 500);
  assert.equal(typingMs('abcd'), 572);
  assert.equal(typingMs('x'.repeat(500)), 1600);
});

test('meeting you repeats the name and when it will text, then suggests work', () => {
  const beats = respond({ type: 'met', name: 'Atlas', checkIn: 'morning' });
  assert.equal(textsOf(beats)[0], "Hey, I'm Atlas. I'll text you every morning.");
  assert.ok(kindsOf(beats).includes('suggestions'));
});

test('agents wait for your yes, unless you let the bot start them itself', () => {
  assert.deepEqual(kindsOf(send(FIX_CHIP)).at(-1), 'plan');
  const trusted = kindsOf(send(FIX_CHIP, 'always'));
  assert.ok(!trusted.includes('plan') && trusted.includes('team'));
});

test('free text gets the honest reply, even when it names an Object member', () => {
  const beats = send('constructor');
  assert.equal(
    textsOf(beats)[0],
    "I'm not wired up to a model yet. The team is building that part.",
  );
  assert.deepEqual(beats.at(-1), { type: 'chips', chips: CHIPS });
});

test('every prompt the bot offers leads to a real answer, and on to another prompt', () => {
  const chipsOf = (beats: Beat[]) =>
    beats.flatMap((beat) => (beat.type === 'chips' ? beat.chips : []));
  const events: ScriptEvent[] = [
    { type: 'met', name: 'Bot', checkIn: 'needs' },
    { type: 'plan-started', jobs: JOBS },
    { type: 'plan-declined' },
    { type: 'all-stopped' },
    { type: 'merging' },
    { type: 'handed-back' },
    { type: 'pick', option: 'Open them' },
    { type: 'pick', option: 'Change the notes first' },
  ];
  const waiting = [FIX_CHIP, ...events.flatMap((event) => chipsOf(respond(event)))];
  const seen = new Set<string>();
  for (const chip of waiting) {
    if (seen.has(chip)) continue;
    seen.add(chip);
    const beats = send(chip);
    assert.ok(!textsOf(beats)[0]?.includes('not wired up'), `"${chip}" has no answer`);
    // In the browser the bot is waiting for your code; Take over is the only thing to do next.
    if (chip !== BROWSE_CHIP) assert.ok(chipsOf(beats).length > 0, `"${chip}" is a dead end`);
    waiting.push(...chipsOf(beats));
  }
});

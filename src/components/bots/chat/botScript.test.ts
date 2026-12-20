import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHIPS_AFTER_MEETING,
  MEETING_START,
  respond,
  typingMs,
  type Beat,
  type MeetingFacts,
  type ScriptEvent,
} from './botScript';
import type { NewItem } from './types';

/** Plays events through the script the way the store does, keeping the facts it sets. */
function play(events: ScriptEvent[], from: MeetingFacts = MEETING_START) {
  let facts = from;
  const beats: Beat[] = [];
  for (const event of events) {
    for (const beat of respond(facts, event)) {
      beats.push(beat);
      if (beat.type === 'facts') facts = { ...facts, ...beat.patch };
    }
  }
  const said = beats.flatMap((beat) => (beat.type === 'say' ? [beat.item] : []));
  return { facts, beats, said, texts: said.flatMap(textOf) };
}

function textOf(item: NewItem): string[] {
  if (item.kind === 'text') return [item.text];
  if (item.kind === 'choice') return [item.prompt];
  return [];
}

function prompts(items: NewItem[]): string[] {
  return items.flatMap((item) => (item.kind === 'choice' ? [item.prompt] : []));
}

const pick = (option: string): ScriptEvent => ({ type: 'pick', option });
const READY: MeetingFacts = { stage: 'ready', step: null, nameMode: false };

test('typingMs grows with the message and caps', () => {
  assert.equal(typingMs(''), 500);
  assert.equal(typingMs('abcd'), 572);
  assert.equal(typingMs('x'.repeat(500)), 1600);
});

test('waking greets, then asks about the look', () => {
  const { said, texts, facts } = play([{ type: 'wake' }]);
  assert.equal(texts[0], "Hey! I'm your Chief of Staff.");
  const last = said.at(-1);
  assert.equal(last?.kind, 'choice');
  if (last?.kind === 'choice') {
    assert.equal(last.prompt, 'First, do you like how I look?');
    assert.deepEqual(last.options, ['Keep this look', 'Change it']);
  }
  assert.equal(facts.stage, 'meeting');
  assert.equal(facts.step, 'look');
});

test('the meeting asks look, name, GitHub, then check-ins, in order', () => {
  const { said, texts, beats, facts } = play([
    { type: 'wake' },
    pick('Keep this look'),
    pick('Chief of Staff'),
    pick('Set up'),
    pick('When it needs me'),
  ]);
  const asked = prompts(said);
  assert.equal(asked.length, 4);
  assert.equal(asked[0], 'First, do you like how I look?');
  assert.equal(asked[1], 'What should I go by?');
  assert.ok(asked[2]?.startsWith('Can I watch your GitHub pull requests?'));
  assert.equal(asked[3], 'When should I text you?');
  assert.equal(texts.at(-1), "All set. What's first?");
  const end = beats.at(-1);
  assert.deepEqual(end, { type: 'chips', chips: CHIPS_AFTER_MEETING });
  assert.equal(facts.stage, 'ready');
});

test('an answered step is not asked again', () => {
  const facts: MeetingFacts = { stage: 'meeting', step: 'name', nameMode: false };
  assert.deepEqual(respond(facts, pick('Keep this look')), []);
});

test('"Change it" opens the character dialog and waits', () => {
  const asked = play([{ type: 'wake' }, pick('Change it')]);
  assert.ok(asked.beats.some((beat) => beat.type === 'open-character'));
  assert.equal(prompts(asked.said).length, 1);
  const saved = play([{ type: 'character-saved' }], asked.facts);
  assert.equal(saved.texts[0], 'Much better.');
  assert.equal(prompts(saved.said)[0], 'What should I go by?');
});

test('"Something else" takes the next message as the name', () => {
  const asked = play([{ type: 'wake' }, pick('Keep this look'), pick('Something else')]);
  assert.equal(asked.facts.nameMode, true);
  const named = play([{ type: 'send', text: 'Bligga' }], asked.facts);
  assert.ok(named.beats.some((beat) => beat.type === 'name' && beat.name === 'Bligga'));
  assert.deepEqual(named.beats[0], { type: 'tapback', tapback: '❤️' });
  assert.equal(named.texts[0], "Got it, I'm Bligga now.");
  assert.ok(prompts(named.said)[0]?.startsWith('Can I watch your GitHub pull requests?'));
  assert.equal(named.facts.nameMode, false);
});

test('"Set up" connects GitHub and logs it', () => {
  const { beats } = play([
    { type: 'wake' },
    pick('Keep this look'),
    pick('Chief of Staff'),
    pick('Set up'),
  ]);
  assert.ok(beats.some((beat) => beat.type === 'connect' && beat.app === 'github'));
  assert.ok(
    beats.some(
      (beat) =>
        beat.type === 'activity' &&
        beat.entry.title === 'Connected GitHub' &&
        beat.entry.state === 'done',
    ),
  );
});

test('free text after the meeting gets the honest reply', () => {
  const { texts, beats } = play([{ type: 'send', text: 'hi' }], READY);
  assert.ok(texts.some((text) => text.includes("I'm not wired up to a model yet")));
  assert.deepEqual(beats.at(-1), { type: 'chips', chips: CHIPS_AFTER_MEETING });
});

test('free text that names an Object member still gets the honest reply', () => {
  const { texts } = play([{ type: 'send', text: 'constructor' }], READY);
  assert.equal(texts[0], "I'm not wired up to a model yet. The team is building that part.");
});

test('"What\'s running right now?" sends a checklist and a question', () => {
  const { said, beats } = play([{ type: 'send', text: "What's running right now?" }], READY);
  const kinds = said.map((item) => item.kind);
  assert.ok(kinds.indexOf('checklist') !== -1);
  assert.ok(kinds.indexOf('choice') > kinds.indexOf('checklist'));
  assert.equal(beats.filter((beat) => beat.type === 'activity').length, 1);
});

test('"Watch PR #658 for me" answers now and follows up later', () => {
  const { texts, beats } = play([{ type: 'send', text: 'Watch PR #658 for me' }], READY);
  assert.ok(texts.includes("On it. I'll tell you when the checks finish."));
  const pause = beats.findIndex((beat) => beat.type === 'pause' && beat.ms >= 5000);
  const working = beats.findIndex((beat) => beat.type === 'mood' && beat.mood === 'working');
  assert.ok(pause !== -1 && working !== -1 && working < pause);
  const after = beats
    .slice(pause)
    .flatMap((beat) => (beat.type === 'say' ? textOf(beat.item) : []));
  assert.ok(after.some((text) => text.includes('#658')));
});

test('"Plan my day" sends a checklist and a file', () => {
  const { said, beats } = play([{ type: 'send', text: 'Plan my day' }], READY);
  const kinds = said.map((item) => item.kind);
  assert.ok(kinds.includes('checklist') && kinds.includes('file'));
  assert.ok(beats.some((beat) => beat.type === 'file' && beat.file.name === "Today's plan"));
});

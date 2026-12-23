import assert from 'node:assert/strict';
import test from 'node:test';
import { BOT_AGENTS, type BotAgent } from '../kit/botAgents';
import { CHIPS, respond, typingMs, type Beat, type ScriptEvent } from './botScript';
import { STORIES } from './stories';
import { BROWSE_CHIP } from './workFlows';

const FIX_CHIP = STORIES[0].ask;

const textsOf = (beats: Beat[]): string[] =>
  beats.flatMap((beat) =>
    beat.type === 'say' && beat.item.kind === 'text' ? [beat.item.text] : [],
  );
const send = (text: string, team: readonly BotAgent[] = BOT_AGENTS) =>
  respond({ type: 'send', text, team });

test('typingMs grows with the message and caps', () => {
  assert.equal(typingMs(''), 500);
  assert.equal(typingMs('abcd'), 572);
  assert.equal(typingMs('x'.repeat(500)), 1600);
});

test('only agents on your team get the work', () => {
  const working = (team: readonly BotAgent[]) =>
    send(FIX_CHIP, team).flatMap((beat) =>
      beat.type === 'say' && beat.item.kind === 'team'
        ? beat.item.agents.map(({ provider }) => provider)
        : [],
    );
  assert.deepEqual(working(['claude', 'codex']), ['claude', 'codex']);
  assert.deepEqual(working(['codex', 'devin']), ['devin', 'codex']);
  assert.deepEqual(working(['grok']), ['grok', 'grok']);
});

test('free text gets the honest reply, even when it names an Object member', () => {
  const beats = send('constructor');
  assert.equal(
    textsOf(beats)[0],
    'I can’t do that one yet. This is a preview, so I only know a few things by heart.',
  );
  assert.deepEqual(beats.at(-1), { type: 'chips', chips: CHIPS });
});

test('every prompt the bot offers leads to a real answer, and on to another prompt', () => {
  const chipsOf = (beats: Beat[]) =>
    beats.flatMap((beat) => (beat.type === 'chips' ? beat.chips : []));
  const events: ScriptEvent[] = [
    ...STORIES.map(({ pr }): ScriptEvent => ({ type: 'merging', pr: pr.number })),
    { type: 'all-stopped' },
    { type: 'handed-back' },
    { type: 'pick', option: 'Yes, publish it' },
    { type: 'pick', option: 'Change the notes first' },
  ];
  const waiting = [...CHIPS, ...events.flatMap((event) => chipsOf(respond(event)))];
  const seen = new Set<string>();
  for (const chip of waiting) {
    if (seen.has(chip)) continue;
    seen.add(chip);
    const beats = send(chip);
    assert.ok(!textsOf(beats)[0]?.includes('can’t do that one'), `"${chip}" has no answer`);
    // In the browser the bot is waiting for your code; Take over is the only thing to do next.
    if (chip !== BROWSE_CHIP) assert.ok(chipsOf(beats).length > 0, `"${chip}" is a dead end`);
    waiting.push(...chipsOf(beats));
  }
});

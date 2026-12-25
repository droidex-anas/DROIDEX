import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DroidVisuals,
  droidVisualsAsApps,
  escapeVisualize,
  unescapeVisualize,
} from './droidVisuals.js';
import type { NormalizedEvent } from './normalize.js';

const VISUAL = '<droid-visualization>\n<b>1</b>\n</droid-visualization>';

function streamed(text: string, size: number): string {
  const visuals = new DroidVisuals();
  const events: NormalizedEvent[] = [];
  for (let at = 0; at < text.length; at += size) {
    const piece = text.slice(at, at + size);
    events.push(
      {
        transcript: {
          kind: 'text',
          forkPointId: 'm1',
          text: piece,
        } as NormalizedEvent['transcript'],
      },
      { missionState: 'running' },
    );
  }
  events.push({ done: true });
  return events
    .flatMap((event) => visuals.translate(event))
    .map((event) => event.transcript?.text ?? '')
    .join('');
}

test('a Droid visual becomes an App, the same streamed in pieces and read back', () => {
  const fence = '``````';
  const reply = `\`\`\`npm i\`\`\` first.\n\n${VISUAL}\n\nNext.`;
  const stored = droidVisualsAsApps(reply);
  assert.equal(stored, reply.replace(VISUAL, `${fence}app\n${VISUAL}\n${fence}\n`));
  for (const size of [1, 5, 64, 1000]) assert.equal(streamed(reply, size), stored);
  assert.equal(droidVisualsAsApps(stored), stored);
});

test('a reply that only talks about the tag, or ends inside it, keeps its words', () => {
  for (const text of [
    'Write `<droid-visualization>` on its own line.',
    `\`\`\`html\n${VISUAL}\n\`\`\`\nThat is the format.`,
    'It starts with\n<droid-vis',
  ]) {
    assert.equal(droidVisualsAsApps(text), text);
    for (const size of [1, 5]) assert.equal(streamed(text, size), text);
  }
});

test('Droid never sees /visualize as its own command, and the prompt reads back unchanged', () => {
  for (const [prompt, sent] of [
    ['/visualize the week', '\\/visualize the week'],
    ['Header:\n/review /Visualize', 'Header:\n/review \\/Visualize'],
    ['Open /visualize/page.tsx', 'Open /visualize/page.tsx'],
  ]) {
    assert.equal(escapeVisualize(prompt), sent);
    assert.equal(unescapeVisualize(sent), prompt);
  }
});

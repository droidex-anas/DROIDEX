// Writes the emoji that Bot's reaction picker offers, with the words that find
// them, from Unicode's own data. Run it again for a newer version:
//   node --import tsx scripts/emoji/build.ts

import { writeFileSync } from 'node:fs';
import { isBotReaction } from '../../packages/protocol/src/bot.ts';

const LIST = 'https://unicode.org/Public/emoji/15.1/emoji-test.txt';
const CLDR = 'https://raw.githubusercontent.com/unicode-org/cldr-json/main/cldr-json';
const OUT = new URL('../../src/components/bots/emoji/emoji.json', import.meta.url);

/** macOS 13.3 draws these; anything newer would show as an empty box there. */
const NEWEST = 15;

const NAMES: Record<string, string> = {
  'Smileys & Emotion': 'Smileys and emotion',
  'People & Body': 'People',
  'Animals & Nature': 'Animals and nature',
  'Food & Drink': 'Food and drink',
  'Travel & Places': 'Travel and places',
  Activities: 'Activities',
  Objects: 'Objects',
  Symbols: 'Symbols',
  Flags: 'Flags',
};

type Words = Record<string, { default?: string[] } | undefined>;

async function get(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${String(response.status)}`);
  return response;
}

const [list, plain, derived] = await Promise.all([
  get(LIST).then((response) => response.text()),
  get(`${CLDR}/cldr-annotations-full/annotations/en/annotations.json`).then(
    (response) => response.json() as Promise<{ annotations: { annotations: Words } }>,
  ),
  get(`${CLDR}/cldr-annotations-derived-full/annotationsDerived/en/annotations.json`).then(
    (response) => response.json() as Promise<{ annotationsDerived: { annotations: Words } }>,
  ),
]);
const words: Words = {
  ...derived.annotationsDerived.annotations,
  ...plain.annotations.annotations,
};

const SKIN_TONE = /[\u{1F3FB}-\u{1F3FF}]/u;
const LINE = /^.+; fully-qualified\s+# (\S+) E([\d.]+) (.+)$/;

const groups: { name: string; emoji: string[] }[] = [];
for (const line of list.split('\n')) {
  const title = /^# group: (.+)$/.exec(line)?.[1];
  if (title) {
    groups.push({ name: NAMES[title] ?? '', emoji: [] });
    continue;
  }
  const [, emoji, version, name] = LINE.exec(line) ?? [];
  if (!emoji || !name || Number(version) > NEWEST) continue;
  if (SKIN_TONE.test(emoji) || !isBotReaction(emoji)) continue;
  const inName = new Set(name.toLowerCase().split(/[^\p{L}\p{N}+]+/u));
  const more = words[emoji.replaceAll('\uFE0F', '')]?.default ?? [];
  const extra = more.filter((word) => !inName.has(word.toLowerCase()));
  // One emoji a line: itself, its name, then the other words that find it.
  groups.at(-1)?.emoji.push([emoji, name, extra.join(' ')].join('|'));
}

const kept = groups.filter(({ name }) => name !== '');
writeFileSync(OUT, `${JSON.stringify(kept, null, 2)}\n`);
console.log(kept.map(({ name, emoji }) => `${name}: ${String(emoji.length)}`).join('\n'));

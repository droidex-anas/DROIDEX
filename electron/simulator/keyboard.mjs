// A US keyboard by USB usage, which starts at 4. A space stands for a key that
// types nothing here.
const FIRST_USAGE = 4;
const SPACE = 0x2c;
const PLAIN = "abcdefghijklmnopqrstuvwxyz1234567890\n    -=[]\\ ;'`,./";
const SHIFTED = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()     _+{}| :"~<>?';

const SHIFT = 0xe1;
const OPTION = 0xe2;
const BACKSPACE = 0x2a;
const RIGHT = 0x4f;
const LEFT = 0x50;

// With Option, a key that puts an accent on the letter after it.
const ACCENTS = {
  '\u0301': { key: 'e', letters: 'aeiou' },
  '\u0300': { key: '`', letters: 'aeiou' },
  '\u0302': { key: 'i', letters: 'aeiou' },
  '\u0308': { key: 'u', letters: 'aeiouy' },
  '\u0303': { key: 'n', letters: 'ano' },
};
// With Option, a key that types another letter.
const LETTERS = { å: 'a', ç: 'c', ø: 'o', æ: "'", œ: 'q', ß: 's' };

// Hebrew, Arabic and the scripts between and after them.
const RIGHT_TO_LEFT = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/;

/** The keys that type a character, or nothing when a US keyboard has none for it. */
export function keysFor(character) {
  const plain = plainKeys(character);
  if (plain) return plain;
  const [letter, accent, ...others] = character.normalize('NFD');
  const small = letter?.toLowerCase();
  if (others.length === 0 && ACCENTS[accent]?.letters.includes(small))
    return [...holding(OPTION, plainKeys(ACCENTS[accent].key)), ...plainKeys(letter)];
  // Text can have the name of something every object has.
  if (!Object.hasOwn(LETTERS, character.toLowerCase())) return undefined;
  const key = LETTERS[character.toLowerCase()];
  const typed = holding(OPTION, plainKeys(key));
  return character === character.toLowerCase() ? typed : holding(SHIFT, typed);
}

/** The keys that take out the character before the last `count` ones of a line. */
export function keysToRemoveBefore(count, line) {
  // A line runs the way of its first letter, and the arrows go by what is seen.
  const isRightToLeft = RIGHT_TO_LEFT.test(line.match(/\p{L}/u)?.[0] ?? '');
  const [back, forward] = isRightToLeft ? [RIGHT, LEFT] : [LEFT, RIGHT];
  return [
    ...Array(count).fill(press(back)),
    press(BACKSPACE),
    ...Array(count).fill(press(forward)),
  ].flat();
}

function plainKeys(character) {
  if (character === ' ') return press(SPACE);
  if (character.length !== 1) return undefined;
  const plain = PLAIN.indexOf(character);
  if (plain >= 0) return press(FIRST_USAGE + plain);
  const shifted = SHIFTED.indexOf(character);
  return shifted >= 0 ? holding(SHIFT, press(FIRST_USAGE + shifted)) : undefined;
}

function press(usage) {
  return [
    { type: 'down', usage },
    { type: 'up', usage },
  ];
}

/** A key that does nothing by itself. */
export const SHIFT_KEYS = press(SHIFT);

const holding = (usage, keys) => [{ type: 'down', usage }, ...keys, { type: 'up', usage }];

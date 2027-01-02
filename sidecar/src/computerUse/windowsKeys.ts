/** Windows virtual-key codes, by the names agents use. Punctuation is where a US keyboard has it. */
const MODIFIERS = new Map([
  ['ctrl', 0x11],
  ['control', 0x11],
  // Agents write shortcuts the Mac way, and Ctrl is what does the same here.
  ['cmd', 0x11],
  ['command', 0x11],
  ['alt', 0x12],
  ['option', 0x12],
  ['shift', 0x10],
  ['win', 0x5b],
]);
const KEYS = new Map([
  ['return', 0x0d],
  ['enter', 0x0d],
  ['tab', 0x09],
  ['escape', 0x1b],
  ['esc', 0x1b],
  ['backspace', 0x08],
  ['delete', 0x2e],
  ['space', 0x20],
  ['pageup', 0x21],
  ['pagedown', 0x22],
  ['end', 0x23],
  ['home', 0x24],
  ['left', 0x25],
  ['up', 0x26],
  ['right', 0x27],
  ['down', 0x28],
  [';', 0xba],
  ['=', 0xbb],
  [',', 0xbc],
  ['-', 0xbd],
  ['.', 0xbe],
  ['/', 0xbf],
  ['`', 0xc0],
  ['[', 0xdb],
  ['\\', 0xdc],
  [']', 0xdd],
  ["'", 0xde],
]);

/** The keys of a chord such as ctrl+shift+p, in the order they go down. */
export function parseKeyChord(chord: string): number[] {
  const names = chord.trim().toLowerCase().split('+');
  const key = keyCode(names.pop() ?? '');
  const modifiers = names.map((name) => MODIFIERS.get(name));
  if (key === undefined || !modifiers.every((code) => code !== undefined))
    throw new Error(
      `key: ${JSON.stringify(chord)} is not a key. Use one such as return, ctrl+s or alt+f4.`,
    );
  return [...new Set(modifiers), key];
}

function keyCode(name: string): number | undefined {
  // Letters and digits have the code of their capital.
  if (/^[a-z0-9]$/.test(name)) return name.toUpperCase().charCodeAt(0);
  const number = /^f([1-9]|1[0-2])$/.exec(name)?.[1];
  return number ? 0x6f + Number(number) : KEYS.get(name);
}

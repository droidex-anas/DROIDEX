// A word is plain or quoted whole, so nothing expands, substitutes or redirects inside it.
// A pattern never opens a word: a file it matches could be named like an option.
const WORD = String.raw`(?:[\w./,:@^~+%-][\w./,:@^~+%=-]*|[\w./]*[\w/][\w./*?-]*|'[^'\n]*'|"[^"$\x60\\\n]*")`;
const TOOL = String.raw`(?:ls|cat|head|tail|wc|pwd|cd|rg|grep|find|git (?:log|show|diff|status|blame|ls-files|rev-parse|merge-base))`;
const STEP = String.raw`${TOOL}(?: +${WORD})*(?: 2>/dev/null)?`;
const READS = new RegExp(String.raw`^ *${STEP}(?: *(?:\||\|\||&&|;) *${STEP})* *$`);
// The options of those tools that run a program or write a file, short forms included.
const ACTS =
  /(?:^| )["']?(?:-(?:exec|ok|delete|fprint|fls)|--(?:pre|host|o(?!neline)|ext|textconv|sear))/;

/**
 * A checkout can hold a folder that Git takes for a repository, whose settings run
 * programs. With this Git leaves such a folder alone, wherever the command runs.
 */
export const READ_ONLY_ENV = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'safe.bareRepository',
  GIT_CONFIG_VALUE_0: 'explicit',
};

/** Whether a shell command surely only reads. Anything unusual counts as not, and so does a Windows shell. */
export const isReadOnlyCommand = (command: string): boolean =>
  process.platform !== 'win32' && READS.test(command) && !ACTS.test(command);

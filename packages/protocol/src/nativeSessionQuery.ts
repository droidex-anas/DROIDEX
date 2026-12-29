import {
  harnessDefinition,
  NATIVE_IMPORT_PROVIDERS,
  type NativeImportProvider,
} from './harnessLists.js';

export interface ParsedNativeSessionLookup {
  nativeSessionId: string;
  provider?: NativeImportProvider;
  source: 'command' | 'id';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODEX_ROLLOUT_UUID_RE =
  /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const OPENCODE_ID_RE = /^ses_[A-Za-z0-9_-]{4,}$/;
const LAUNCHER_EXECUTABLES = new Set(['env', 'npx', 'pnpx', 'bunx']);

export function isSafeNativeSessionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    value !== '.' &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('..') &&
    !value.includes('\0')
  );
}

function stripWrappingQuotes(token: string): string {
  if (token.length < 2) return token;
  const first = token[0];
  const last = token[token.length - 1];
  const isQuoted =
    (first === '"' && last === '"') ||
    (first === "'" && last === "'") ||
    (first === '`' && last === '`');
  return isQuoted ? token.slice(1, -1) : token;
}

function stripJsonlSuffix(value: string): string {
  return value.endsWith('.jsonl') ? value.slice(0, -'.jsonl'.length) : value;
}

function readQuotedSegment(
  line: string,
  start: number,
  quote: string,
): { text: string; nextIndex: number } {
  let text = '';
  let i = start;
  while (i < line.length) {
    const ch = line.charAt(i);
    if (ch === '\\' && quote === '"' && i + 1 < line.length) {
      text += line.charAt(i + 1);
      i += 2;
      continue;
    }
    if (ch === quote) return { text, nextIndex: i + 1 };
    text += ch;
    i += 1;
  }
  return { text, nextIndex: i };
}

function tokenizeShellLine(line: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let i = 0;

  while (i < line.length) {
    const ch = line.charAt(i);
    if (ch === '"' || ch === "'" || ch === '`') {
      const seg = readQuotedSegment(line, i + 1, ch);
      current += seg.text;
      inToken = true;
      i = seg.nextIndex;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      i += 1;
      continue;
    }
    if (ch === '\\' && i + 1 < line.length) {
      current += line.charAt(i + 1);
      inToken = true;
      i += 2;
      continue;
    }
    current += ch;
    inToken = true;
    i += 1;
  }
  if (inToken) tokens.push(current);
  return tokens;
}

function executableName(token: string): string {
  const slash = Math.max(token.lastIndexOf('/'), token.lastIndexOf('\\'));
  const base = slash >= 0 ? token.slice(slash + 1) : token;
  return base.replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
}

function isCommandSessionIdToken(token: string | undefined): token is string {
  if (!token || token.startsWith('-')) return false;
  const cleaned = stripJsonlSuffix(stripWrappingQuotes(token).trim());
  return isSafeNativeSessionId(cleaned) && !/[;|&`$<>]/.test(cleaned);
}

function normalizeCommandSessionId(token: string): string {
  const cleaned = stripJsonlSuffix(stripWrappingQuotes(token).trim());
  const codexRollout = CODEX_ROLLOUT_UUID_RE.exec(cleaned);
  return codexRollout?.[1] ?? cleaned;
}

function matchInlineFlagValue(token: string, prefixes: readonly string[]): string | undefined {
  for (const prefix of prefixes) {
    if (token.startsWith(prefix)) return token.slice(prefix.length);
  }
  return undefined;
}

function extractFlagValue(
  tokens: readonly string[],
  startIndex: number,
  shortFlags: readonly string[],
  longFlags: readonly string[],
): string | null {
  const inlinePrefixes = [...longFlags, ...shortFlags].map((flag) => `${flag}=`);
  for (let i = startIndex; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '--') break;
    if (shortFlags.includes(token) || longFlags.includes(token)) {
      const next = tokens[i + 1];
      return isCommandSessionIdToken(next) ? normalizeCommandSessionId(next) : null;
    }
    const inlineValue = matchInlineFlagValue(token, inlinePrefixes);
    if (inlineValue !== undefined) {
      return isCommandSessionIdToken(inlineValue) ? normalizeCommandSessionId(inlineValue) : null;
    }
  }
  return null;
}

function findSubcommandIndex(
  tokens: readonly string[],
  startIndex: number,
  subcommand: string,
  valueFlags: ReadonlySet<string>,
): number {
  for (let i = startIndex; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '--') return -1;
    if (token.startsWith('-')) {
      if (valueFlags.has(token)) i += 1;
      continue;
    }
    return token.toLowerCase() === subcommand ? i : -1;
  }
  return -1;
}

function extractPositionalAfterSubcommand(
  tokens: readonly string[],
  startIndex: number,
  subcommand: string,
  valueFlags: ReadonlySet<string>,
): string | null {
  const subIdx = findSubcommandIndex(tokens, startIndex, subcommand, valueFlags);
  if (subIdx < 0) return null;

  for (let i = subIdx + 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '--') {
      const next = tokens[i + 1];
      return isCommandSessionIdToken(next) ? normalizeCommandSessionId(next) : null;
    }
    if (token.startsWith('-')) {
      if (valueFlags.has(token)) i += 1;
      continue;
    }
    return isCommandSessionIdToken(token) ? normalizeCommandSessionId(token) : null;
  }
  return null;
}

const CODEX_VALUE_FLAGS = new Set([
  '-c',
  '--config',
  '-m',
  '--model',
  '-p',
  '--profile',
  '-s',
  '--sandbox',
  '-a',
  '--ask-for-approval',
  '-C',
  '--cd',
  '--add-dir',
]);

const DROID_VALUE_FLAGS = new Set([
  '-m',
  '--model',
  '--cwd',
  '-C',
  '--auto',
  '--output-format',
  '-o',
]);

function skipCommandPrefixes(tokens: readonly string[]): number {
  let idx = 0;
  while (idx < tokens.length) {
    const token = tokens[idx];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      idx += 1;
      continue;
    }
    if (LAUNCHER_EXECUTABLES.has(executableName(token))) {
      idx += 1;
      while (idx < tokens.length && tokens[idx].startsWith('-')) idx += 1;
      continue;
    }
    break;
  }
  return idx;
}

const PROVIDER_RESUME_EXTRACTORS: Record<
  NativeImportProvider,
  (tokens: readonly string[], argStart: number) => string | null
> = {
  claude: (tokens, argStart) => extractFlagValue(tokens, argStart, ['-r'], ['--resume']),
  codex: (tokens, argStart) =>
    extractPositionalAfterSubcommand(tokens, argStart, 'resume', CODEX_VALUE_FLAGS) ??
    extractFlagValue(tokens, argStart, ['-r'], ['--resume']),
  droid: (tokens, argStart) =>
    extractFlagValue(tokens, argStart, ['-r'], ['--resume']) ??
    extractPositionalAfterSubcommand(tokens, argStart, 'resume', DROID_VALUE_FLAGS),
  opencode: (tokens, argStart) => extractFlagValue(tokens, argStart, ['-s'], ['--session']),
  copilot: (tokens, argStart) =>
    extractFlagValue(tokens, argStart, ['-r'], ['--resume', '--session-id']),
  grok: (tokens, argStart) => extractFlagValue(tokens, argStart, ['-r'], ['--resume']),
  antigravity: (tokens, argStart) => extractFlagValue(tokens, argStart, ['-r'], ['--conversation']),
};

function extractProviderResumeId(
  exe: string,
  tokens: readonly string[],
  argStart: number,
): { provider: NativeImportProvider; nativeSessionId: string } | null {
  const provider = NATIVE_IMPORT_PROVIDERS.find((id) => harnessDefinition(id).cli.command === exe);
  if (!provider) return null;
  const nativeSessionId = PROVIDER_RESUME_EXTRACTORS[provider](tokens, argStart);
  return nativeSessionId ? { provider, nativeSessionId } : null;
}

function parseResumeCommandLine(rawLine: string): ParsedNativeSessionLookup | null {
  const stripped = rawLine.trim().replace(/^[$%>]\s+/, '');
  if (!stripped) return null;
  const tokens = tokenizeShellLine(stripped);
  if (tokens.length < 2) return null;

  const idx = skipCommandPrefixes(tokens);
  const exeToken = tokens.at(idx);
  if (!exeToken) return null;

  const match = extractProviderResumeId(executableName(exeToken), tokens, idx + 1);
  return match ? { ...match, source: 'command' } : null;
}

function parseBareSessionId(raw: string): ParsedNativeSessionLookup | null {
  const unwrapped = stripWrappingQuotes(raw.trim()).trim();
  if (!unwrapped || /\s/.test(unwrapped)) return null;
  const cleaned = stripJsonlSuffix(unwrapped);

  if (UUID_RE.test(cleaned)) {
    return { nativeSessionId: cleaned, source: 'id' };
  }
  const codexRollout = CODEX_ROLLOUT_UUID_RE.exec(cleaned);
  if (codexRollout?.[1]) {
    return { provider: 'codex', nativeSessionId: codexRollout[1], source: 'id' };
  }
  if (OPENCODE_ID_RE.test(cleaned) && isSafeNativeSessionId(cleaned)) {
    return { nativeSessionId: cleaned, source: 'id' };
  }
  return null;
}

// Pure text parser for a bare session ID or pasted harness resume command
// (`claude --resume <id>`, `codex resume <id>`, `droid --resume <id>`,
// `opencode --session <id>`, `agy --conversation <id>`). Never executes anything.
export function parseNativeSessionLookup(input: string): ParsedNativeSessionLookup | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const bare = parseBareSessionId(trimmed);
  if (bare) return bare;

  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > 6) return null;

  for (const line of lines) {
    const parsed = parseResumeCommandLine(line);
    if (parsed) return parsed;
  }
  return null;
}

import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { link, mkdir, open, readdir, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  isSafeNativeSessionId,
  isFileImport,
  NATIVE_IMPORT_PROVIDERS,
  parseNativeSessionLookup,
  type Autonomy,
  type DroidProfile,
  type FileImportProvider,
  type NativeImportProvider,
  type SessionInteractionMode,
  type NativeSessionCandidate,
} from '@droidex/protocol';
export { isSafeNativeSessionId };
import { nonEmptyEnv, providerSessionsDir } from './droidexPaths.js';
import { altSessionRoots } from './droidProfiles.js';
import { errMsg } from './errors.js';
import { canonicalPath } from './filesystemPaths.js';
import { nativePositionAt, type NativePosition } from './nativePosition.js';
import {
  hasSessionTag,
  PROJECT_THREAD_TAG,
  readAdjacentSessionSettings,
} from './historySessionFileCache.js';
import { isBotTranscriptStart } from './ownedSession.js';
import { PERMISSION_SEMANTICS_REVISION } from './permissionSemantics.js';
import { PROJECT_THREAD_BRIEF_PREFIX } from './projects/projectThreadBrief.js';
import { autonomyOfClaudeMode } from './providers/claude/claudePermissions.js';
import { autonomyOfCodexTurn } from './providers/codex/codexApprovals.js';
import { codexHome } from './providers/codex/codexHarnessProcesses.js';
import { unquoteFilePaths } from './providers/turnAttachments.js';
import { readSessionFileHead } from './sessionFileHead.js';
import type { StoredMessageLine } from './sessionTranscriptParser.js';
import { openCodeDataRoots } from './usage/OpenCodeIngest.js';
import { dateMs, firstNonEmpty, numberValue, objectValue, stringValue } from './values.js';

export const NATIVE_LIST_LIMIT = 60;
export const MAX_NATIVE_SESSION_LIST_LIMIT = 150;
const DEFAULT_SCAN_CAP_PER_PROVIDER = 800;
const FILTERED_SCAN_CAP_PER_PROVIDER = 2_000;
const CLAUDE_HEAD_BYTES = 64 * 1024;
const CLAUDE_TAIL_BYTES = 32 * 1024;
const CODEX_HEAD_BYTES = 256 * 1024;
const MAX_IMPORTED_MESSAGES = 4_000;
const MAX_IMPORTED_BYTES = 24 * 1024 * 1024;
const MAX_JSONL_LINE_BYTES = 16 * 1024 * 1024;
const OPENCODE_MESSAGE_PAGE_SIZE = 500;
const OPENCODE_PART_BATCH_SIZE = 200;
const MAX_TOOL_RESULT_CHARS = 16_000;
const MAX_TITLE_CHARS = 100;
const MAX_PREVIEW_CHARS = 160;
const MIN_SESSION_FILE_BYTES = 64;

const STAT_CONCURRENCY = 32;
const SUMMARIZE_CONCURRENCY = 16;
// Above one filtered scan of every provider, so a scan cannot evict its own entries.
const MAX_SUMMARY_CACHE_ENTRIES = 8_192;

interface CachedSummaryEntry {
  mtimeMs: number;
  size: number;
  settingsMtimeMs?: number;
  candidate: NativeSessionCandidate | null;
}

const summaryCache = new Map<string, CachedSummaryEntry>();

function getCachedSummary(
  filePath: string,
  mtimeMs: number,
  size: number,
  settingsMtimeMs?: number,
): { hit: true; candidate: NativeSessionCandidate | null } | { hit: false } {
  const entry = summaryCache.get(filePath);
  if (
    entry?.mtimeMs !== mtimeMs ||
    entry.size !== size ||
    entry.settingsMtimeMs !== settingsMtimeMs
  ) {
    return { hit: false };
  }
  return { hit: true, candidate: entry.candidate };
}

function setCachedSummary(
  filePath: string,
  mtimeMs: number,
  size: number,
  candidate: NativeSessionCandidate | null,
  settingsMtimeMs?: number,
): void {
  if (summaryCache.size >= MAX_SUMMARY_CACHE_ENTRIES && !summaryCache.has(filePath)) {
    const oldestKey = summaryCache.keys().next().value;
    if (oldestKey !== undefined) summaryCache.delete(oldestKey);
  }
  summaryCache.set(filePath, {
    mtimeMs,
    size,
    ...(settingsMtimeMs !== undefined ? { settingsMtimeMs } : {}),
    candidate,
  });
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(concurrency, items.length);
  const workers: Promise<void>[] = [];
  for (let w = 0; w < workerCount; w += 1) {
    workers.push(
      (async () => {
        while (nextIndex < items.length) {
          const idx = nextIndex;
          nextIndex += 1;
          results[idx] = await fn(items[idx]);
        }
      })(),
    );
  }
  await Promise.all(workers);
  return results;
}

const CLAUDE_NON_USER_PREFIXES = [
  '<local-command',
  '<command-name>',
  '<command-message>',
  '<command-args>',
  '<task-notification>',
  '<system-reminder>',
  '<system-notification>',
  '<bash-input>',
  '<bash-stdout>',
  '<bash-stderr>',
  '<ci-monitor-event>',
  '<scheduled-task',
  '<droidex>',
  '<relay ',
  '<wake ',
  '<channel ',
  '<mcp-notification',
  '<tool-notification',
  '<subagent-notification',
  '<artifact-content-authored-by-others',
  '[Request interrupted by user]',
  '[Request interrupted by user for tool use]',
  '[Subagent hand-back]',
  '[Artifact comment sent to Claude]',
];

const CODEX_BOILERPLATE_PREFIXES = [
  '# AGENTS.md instructions',
  '<environment_context>',
  '<permissions instructions>',
  '<INSTRUCTIONS>',
  '<skills_instructions>',
  '<multi_agent_role>',
  '<multi_agent_mode>',
  '<guardian_tool_descriptions>',
  '<guardian_context_omission>',
  '<codex_internal_context',
  '<recommended_plugins>',
  '<send_user_message_question_reply>',
  '<subagent_notification>',
  '<turn_aborted>',
  '<task-notification>',
  '<system-reminder>',
  '<system-notification>',
  '<image ',
  '<image>',
  '</image>',
  'The following is the Codex agent history',
  '>>> RETAINED USER INSTRUCTIONS',
  '>>> TRANSCRIPT ',
  '>>> PARENT TURN PERMISSION CONTEXT',
  '>>> APPROVAL REQUEST',
];

const CODEX_RETAINED_LINE_RE =
  /^\[\d+\]\s+(?:Retained source order:|user:|assistant:|tool\s+\S+\s+(?:call|result):)/;

const OPENCODE_NON_USER_PREFIXES = [
  '<system-reminder>',
  '<system-notification>',
  '<task-notification>',
];

export interface NativeSessionSources {
  claudeProjectsDir: string;
  codexSessionsDir: string;
  opencodeDbPath: string;
  droidMainSessionsDir: string;
  droidAltRoots: readonly { profile: DroidProfile; root: string }[];
}

export interface NativeSessionLookupOptions {
  includeUnclaimedExternal?: boolean;
}

export type NativeSessionLookup = (candidate: {
  provider: NativeImportProvider;
  nativeSessionId: string;
  droidProfile?: DroidProfile;
}) => string | undefined;

export interface ListNativeSessionsOptions {
  provider?: FileImportProvider;
  cwd?: string;
  query?: string;
  limit?: number;
  findExistingAppSessionId?: NativeSessionLookup;
}

export interface ImportNativeTranscriptRequest {
  provider: Exclude<FileImportProvider, 'droid'>;
  nativeSessionId: string;
}

/** What a chat last ran on in its own app, so that it goes on the same way here. */
export interface ImportedChatSettings {
  modelId?: string | undefined;
  reasoningEffort?: string | undefined;
  ultracode?: boolean | undefined;
  autonomyLevel?: Autonomy | undefined;
  interactionMode?: SessionInteractionMode | undefined;
}

export interface ImportedProviderTranscript {
  appSessionId: string;
  providerSessionId: string;
  provider: Exclude<NativeImportProvider, 'droid'>;
  resumeId?: string;
  cwd: string;
  title: string;
  modelId?: string;
  updatedAt: number;
  lines: string[];
  position?: NativePosition;
}

interface ScannedFile {
  path: string;
  id: string;
  mtimeMs: number;
  size: number;
}

interface ScannedCodexFile {
  path: string;
  mtimeMs: number;
  size: number;
}

interface ScannedDroidFile extends ScannedFile {
  droidProfile?: DroidProfile;
  priority: number;
}

function defaultSources(): NativeSessionSources {
  const claudeConfig = nonEmptyEnv(process.env.CLAUDE_CONFIG_DIR, join(homedir(), '.claude'));
  const openCodeRoot = openCodeDataRoots()[0] ?? join(homedir(), '.local', 'share', 'opencode');
  return {
    claudeProjectsDir: join(claudeConfig, 'projects'),
    codexSessionsDir: join(codexHome(), 'sessions'),
    opencodeDbPath: join(openCodeRoot, 'opencode.db'),
    droidMainSessionsDir: join(homedir(), '.factory', 'sessions'),
    droidAltRoots: altSessionRoots(),
  };
}

function resolveSources(overrides?: Partial<NativeSessionSources>): NativeSessionSources {
  const base = defaultSources();
  return overrides ? { ...base, ...overrides } : base;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

interface BufferedTranscriptEntry {
  json: string;
  bytes: number;
  isUserPrompt: boolean;
}

function isUserPromptMessage(line: StoredMessageLine): boolean {
  if (line.message?.role !== 'user') return false;
  const content = line.message.content;
  return (
    Array.isArray(content) &&
    content.some((block) => {
      const b = objectValue(block);
      return b?.type === 'text' && Boolean(stringValue(b.text)?.trim());
    })
  );
}

function truncateToUtf8Bytes(text: string, maxUtf8Bytes: number): string {
  const suffix = '\n… [truncated]';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  if (maxUtf8Bytes <= suffixBytes) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxUtf8Bytes) return text;
  const target = maxUtf8Bytes - suffixBytes;
  let lo = 0;
  let hi = Math.min(text.length, target);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= target) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  if (lo > 0) {
    const code = text.charCodeAt(lo - 1);
    if (code >= 0xd800 && code <= 0xdbff) lo -= 1;
  }
  return `${text.slice(0, lo)}${suffix}`;
}

function fitMessageLineToBudget(
  line: StoredMessageLine,
  maxBytes: number,
): BufferedTranscriptEntry | null {
  const rawJson = JSON.stringify(line);
  const rawBytes = Buffer.byteLength(rawJson, 'utf8') + 1;
  const isUserPrompt = isUserPromptMessage(line);
  if (rawBytes <= maxBytes) return { json: rawJson, bytes: rawBytes, isUserPrompt };

  const content = line.message?.content;
  if (!line.message || !Array.isArray(content)) return null;

  let budget = Math.max(128, Math.floor((maxBytes - 512) / 2));
  for (let attempt = 0; attempt < 6 && budget >= 64; attempt += 1) {
    const capped = content.slice(0, 64);
    const perBlock = Math.max(64, Math.floor(budget / Math.max(1, capped.length)));
    const trimmedBlocks: Record<string, unknown>[] = [];
    for (const item of capped) {
      const block = objectValue(item);
      if (!block) continue;
      const btype = stringValue(block.type);
      if (btype === 'text' && typeof block.text === 'string') {
        trimmedBlocks.push({ ...block, text: truncateToUtf8Bytes(block.text, perBlock) });
      } else if (btype === 'thinking' && typeof block.thinking === 'string') {
        trimmedBlocks.push({
          ...block,
          thinking: truncateToUtf8Bytes(block.thinking, perBlock),
        });
      } else if (btype === 'tool_result' && typeof block.content === 'string') {
        trimmedBlocks.push({
          ...block,
          content: truncateToUtf8Bytes(block.content, perBlock),
        });
      } else if (btype === 'tool_use') {
        trimmedBlocks.push({ ...block, input: { truncated: true } });
      } else {
        trimmedBlocks.push(block);
      }
    }

    const candidate: StoredMessageLine = {
      ...line,
      message: { ...line.message, content: trimmedBlocks },
    };
    const json = JSON.stringify(candidate);
    const bytes = Buffer.byteLength(json, 'utf8') + 1;
    if (bytes <= maxBytes) {
      return { json, bytes, isUserPrompt: isUserPromptMessage(candidate) };
    }
    budget = Math.floor(budget / 2);
  }
  return null;
}

// Keep a rolling window of the newest messages bounded by both count and
// serialized byte size so huge native transcripts never exhaust memory while
// retaining at least one genuine user prompt whenever the session had one.
export class BoundedTranscriptBuffer {
  private entries: (BufferedTranscriptEntry | undefined)[] = [];
  private head = 0;
  private totalBytes = 0;
  private userPromptCount = 0;
  private pinnedFirstUser: { json: string; bytes: number } | null = null;

  constructor(
    private readonly maxMessages = MAX_IMPORTED_MESSAGES,
    private readonly maxBytes = MAX_IMPORTED_BYTES,
  ) {}

  push(line: StoredMessageLine): void {
    const fitted = fitMessageLineToBudget(line, this.maxBytes);
    if (!fitted) return;
    if (fitted.isUserPrompt && !this.pinnedFirstUser) {
      this.pinnedFirstUser = { json: fitted.json, bytes: fitted.bytes };
    }
    this.entries.push(fitted);
    this.totalBytes += fitted.bytes;
    if (fitted.isUserPrompt) this.userPromptCount += 1;

    while (this.entries.length - this.head > this.maxMessages || this.totalBytes > this.maxBytes) {
      const dropped = this.entries[this.head];
      this.entries[this.head] = undefined;
      this.head += 1;
      if (!dropped) continue;
      this.totalBytes -= dropped.bytes;
      if (dropped.isUserPrompt) this.userPromptCount -= 1;
    }

    if (this.head >= 512 && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
  }

  setFallbackUserPrompt(line: StoredMessageLine): void {
    if (this.pinnedFirstUser) return;
    const fitted = fitMessageLineToBudget(line, this.maxBytes);
    if (fitted?.isUserPrompt) {
      this.pinnedFirstUser = { json: fitted.json, bytes: fitted.bytes };
    }
  }

  hasUser(): boolean {
    return this.userPromptCount > 0 || this.pinnedFirstUser !== null;
  }

  toJsonLines(): string[] {
    if (this.userPromptCount === 0 && this.pinnedFirstUser) {
      let start = this.head;
      let bytes = this.totalBytes;
      while (
        start < this.entries.length &&
        (this.entries.length - start + 1 > this.maxMessages ||
          bytes + this.pinnedFirstUser.bytes > this.maxBytes)
      ) {
        const dropped = this.entries[start];
        start += 1;
        if (dropped) bytes -= dropped.bytes;
      }
      const out = [this.pinnedFirstUser.json];
      for (let i = start; i < this.entries.length; i += 1) {
        const entry = this.entries[i];
        if (entry) out.push(entry.json);
      }
      return out;
    }

    const out: string[] = [];
    for (let i = this.head; i < this.entries.length; i += 1) {
      const entry = this.entries[i];
      if (entry) out.push(entry.json);
    }
    return out;
  }
}

function takePrefixUtf8(parts: readonly Buffer[], extra: Buffer, maxBytes: number): string {
  const out: Buffer[] = [];
  let remaining = maxBytes;
  for (const part of parts) {
    if (remaining <= 0) break;
    const slice = part.length <= remaining ? part : part.subarray(0, remaining);
    out.push(slice);
    remaining -= slice.length;
  }
  if (remaining > 0 && extra.length > 0) {
    out.push(extra.length <= remaining ? extra : extra.subarray(0, remaining));
  }
  return Buffer.concat(out).toString('utf8');
}

/** Resolves to where the last complete line ends. One still being written is left out. */
async function forEachJsonlLine(
  filePath: string,
  onLine: (line: string) => void,
  options?: {
    start?: number;
    onOversizedLine?: (prefix: string) => void;
    oversizedPrefixBytes?: number;
  },
): Promise<number> {
  const stream = createReadStream(filePath, { start: options?.start, highWaterMark: 64 * 1024 });
  let chunkStart = options?.start ?? 0;
  let completeEnd = chunkStart;
  const onOversizedLine = options?.onOversizedLine;
  const oversizedPrefixBytes = options?.oversizedPrefixBytes ?? CLAUDE_HEAD_BYTES;
  let lineParts: Buffer[] = [];
  let lineBytes = 0;
  let skippingOversizedLine = false;
  let oversizedPrefix: string | null = null;

  const flushLine = () => {
    if (skippingOversizedLine) {
      if (oversizedPrefix !== null && onOversizedLine) onOversizedLine(oversizedPrefix);
    } else if (lineBytes > 0) {
      const single = lineParts.length === 1 ? lineParts[0] : undefined;
      let buf = single ?? Buffer.concat(lineParts, lineBytes);
      if (buf.length > 0 && buf[buf.length - 1] === 0x0d) {
        buf = buf.subarray(0, buf.length - 1);
      }
      if (buf.length > 0) onLine(buf.toString('utf8'));
    }
    lineParts = [];
    lineBytes = 0;
    skippingOversizedLine = false;
    oversizedPrefix = null;
  };

  try {
    for await (const rawChunk of stream) {
      if (!(rawChunk instanceof Uint8Array)) continue;
      const chunk = Buffer.from(rawChunk.buffer, rawChunk.byteOffset, rawChunk.byteLength);
      let start = 0;
      while (start < chunk.length) {
        const nl = chunk.indexOf(0x0a, start);
        const end = nl === -1 ? chunk.length : nl;
        if (!skippingOversizedLine && end > start) {
          const slice = chunk.subarray(start, end);
          if (lineBytes + slice.length > MAX_JSONL_LINE_BYTES) {
            skippingOversizedLine = true;
            if (onOversizedLine) {
              oversizedPrefix = takePrefixUtf8(lineParts, slice, oversizedPrefixBytes);
            }
            lineParts = [];
            lineBytes = 0;
          } else {
            lineParts.push(slice);
            lineBytes += slice.length;
          }
        }
        if (nl === -1) break;
        flushLine();
        start = nl + 1;
        completeEnd = chunkStart + start;
      }
      chunkStart += chunk.length;
    }
  } finally {
    stream.destroy();
  }
  return completeEnd;
}

function compactWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function deriveTitle(text: string, fallback: string): string {
  const firstLine = text
    .split(/\r?\n/)
    .map((line) => compactWhitespace(line))
    .find((line) => line.length > 0);
  if (!firstLine) return fallback;
  return firstLine.length > MAX_TITLE_CHARS
    ? `${firstLine.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`
    : firstLine;
}

function derivePreview(text: string): string | undefined {
  const cleaned = compactWhitespace(text);
  if (!cleaned) return undefined;
  return cleaned.length > MAX_PREVIEW_CHARS
    ? `${cleaned.slice(0, MAX_PREVIEW_CHARS - 1).trimEnd()}…`
    : cleaned;
}

function truncateToolOutput(text: string): string {
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n… [truncated]`;
}

function recordTimestampMs(value: unknown, fallback: number): number {
  const parsed = dateMs(stringValue(value));
  return parsed > 0 ? parsed : fallback;
}

function extractJsonTimestampMs(line: string, fallback: number): number {
  const match = /"timestamp"\s*:\s*"/.exec(line);
  if (!match) return fallback;
  const raw = readTruncatedJsonString(line, match.index + match[0].length - 1, 64);
  return recordTimestampMs(raw, fallback);
}

async function readHeadAndTailLines(
  filePath: string,
  sizeBytes: number,
  headBytes: number,
  tailBytes = 0,
): Promise<{ headLines: string[]; tailLines: string[]; truncatedHeadLine?: string }> {
  const fh = await open(filePath, 'r');
  try {
    const headLen = Math.min(sizeBytes, headBytes);
    const headBuf = Buffer.alloc(headLen);
    const { bytesRead: readHead } = await fh.read(headBuf, 0, headLen, 0);
    const headLines = headBuf.subarray(0, readHead).toString('utf8').split(/\r?\n/);
    const truncatedHeadLine = readHead < sizeBytes ? headLines.pop() : undefined;

    let tailLines: string[] = [];
    if (tailBytes > 0 && sizeBytes > headLen) {
      const tailStart = Math.max(headLen, sizeBytes - tailBytes);
      const tailLen = sizeBytes - tailStart;
      const tailBuf = Buffer.alloc(tailLen);
      const { bytesRead: readTail } = await fh.read(tailBuf, 0, tailLen, tailStart);
      tailLines = tailBuf.subarray(0, readTail).toString('utf8').split(/\r?\n/);
      if (tailStart > 0) tailLines.shift();
    }
    return {
      headLines: headLines.filter(Boolean),
      tailLines: tailLines.filter(Boolean),
      ...(truncatedHeadLine ? { truncatedHeadLine } : {}),
    };
  } finally {
    await fh.close();
  }
}

function readTruncatedJsonString(
  source: string,
  startQuoteIndex: number,
  maxRawChars = 2048,
): string | undefined {
  if (source[startQuoteIndex] !== '"') return undefined;
  const end = Math.min(source.length, startQuoteIndex + 1 + maxRawChars);
  let i = startQuoteIndex + 1;
  let safeEnd = i;
  while (i < end) {
    const ch = source[i];
    if (ch === '"') {
      safeEnd = i;
      break;
    }
    if (ch === '\\') {
      if (i + 1 >= end) break;
      const next = source[i + 1];
      if (next === 'u') {
        if (i + 6 > end) break;
        if (!/^[0-9a-fA-F]{4}$/.test(source.slice(i + 2, i + 6))) break;
        i += 6;
      } else {
        i += 2;
      }
      safeEnd = i;
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code < 0x20) break;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 >= end) break;
    i += 1;
    safeEnd = i;
  }
  const raw = source.slice(startQuoteIndex + 1, safeEnd);
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(`"${raw}"`);
    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return objectValue(parsed) ?? null;
  } catch {
    return null;
  }
}

export function matchesFilter(
  candidate: NativeSessionCandidate,
  canonicalCwd: string | null,
  queryLower: string,
): boolean {
  if (canonicalCwd) {
    if (!candidate.cwd || canonicalPath(candidate.cwd) !== canonicalCwd) return false;
  }
  if (!queryLower) return true;
  return (
    candidate.title.toLowerCase().includes(queryLower) ||
    candidate.cwd.toLowerCase().includes(queryLower) ||
    (candidate.preview?.toLowerCase().includes(queryLower) ?? false) ||
    candidate.nativeSessionId.toLowerCase().includes(queryLower) ||
    candidate.provider.includes(queryLower)
  );
}

// ── Claude Code ──────────────────────────────────────────────────────

function isClaudeUserPromptText(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed) return false;
  return !CLAUDE_NON_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function isClaudeNonHumanUserRecord(record: Record<string, unknown>): boolean {
  if (
    record.isSidechain === true ||
    record.isMeta === true ||
    record.isCompactSummary === true ||
    record.isVisibleInTranscriptOnly === true ||
    record.isSynthetic === true
  ) {
    return true;
  }
  const origin = objectValue(record.origin);
  if (origin) {
    const kind = stringValue(origin.kind);
    if (kind && kind !== 'human') return true;
    const body = stringValue(origin.body);
    if (body?.startsWith('[Subagent hand-back]')) return true;
  }
  return false;
}

function extractClaudeUserText(content: unknown): string {
  if (typeof content === 'string') {
    const trimmed = unquoteFilePaths(content.trim());
    return isClaudeUserPromptText(trimmed) ? trimmed : '';
  }
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    const block = objectValue(item);
    if (block?.type === 'text') {
      const text = unquoteFilePaths(stringValue(block.text)?.trim() ?? '');
      if (text && isClaudeUserPromptText(text)) parts.push(text);
    }
  }
  return parts.join('\n').trim();
}

function isUsableClaudeModel(model: string | undefined): string | undefined {
  if (!model || model.startsWith('<')) return undefined;
  return model;
}

async function collectClaudeFiles(projectsDir: string): Promise<ScannedFile[]> {
  if (!existsSync(projectsDir)) return [];
  let projectDirs;
  try {
    projectDirs = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirNames = projectDirs.filter((d) => d.isDirectory()).map((d) => d.name);
  const candidatesPerDir = await mapConcurrent(dirNames, 16, async (dirName) => {
    const projectPath = join(projectsDir, dirName);
    let files;
    try {
      files = await readdir(projectPath, { withFileTypes: true });
    } catch {
      return [] as { path: string; id: string }[];
    }
    const found: { path: string; id: string }[] = [];
    for (const fileEntry of files) {
      if (!fileEntry.isFile() || !fileEntry.name.endsWith('.jsonl')) continue;
      if (fileEntry.name.startsWith('agent-')) continue;
      const id = fileEntry.name.slice(0, -'.jsonl'.length);
      if (!isSafeNativeSessionId(id)) continue;
      found.push({ path: join(projectPath, fileEntry.name), id });
    }
    return found;
  });
  const pending = candidatesPerDir.flat();
  const statted = await mapConcurrent(pending, STAT_CONCURRENCY, async (entry) => {
    try {
      const st = await stat(entry.path);
      if (st.size < MIN_SESSION_FILE_BYTES) return null;
      return { path: entry.path, id: entry.id, mtimeMs: st.mtimeMs, size: st.size };
    } catch {
      return null;
    }
  });
  const results = statted.filter((item): item is ScannedFile => item !== null);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

interface ClaudeSummaryAcc {
  cwd: string;
  customTitle?: string;
  summaryTitle?: string;
  firstUserText?: string;
  tailUserText?: string;
  modelId?: string;
}

function extractOversizedClaudeHeadPrompt(line: string): { cwd?: string; text?: string } {
  if (!/"type"\s*:\s*"user"/.test(line) && !/"role"\s*:\s*"user"/.test(line)) return {};
  if (/"isSidechain"\s*:\s*true/.test(line) || /"isMeta"\s*:\s*true/.test(line)) return {};

  let cwd: string | undefined;
  const cwdMatch = /"cwd"\s*:\s*"/.exec(line);
  if (cwdMatch) {
    cwd = readTruncatedJsonString(line, cwdMatch.index + cwdMatch[0].length - 1, 1024);
  }

  const msgMatch = /"message"\s*:\s*\{/.exec(line);
  const slice = msgMatch ? line.slice(msgMatch.index + msgMatch[0].length) : line;
  const contentMatch = /"content"\s*:\s*(["[])/.exec(slice);
  let text: string | undefined;
  if (contentMatch) {
    const token = contentMatch[1];
    const tokenPos = contentMatch.index + contentMatch[0].length - 1;
    if (token === '"') {
      text = readTruncatedJsonString(slice, tokenPos)?.trim();
    } else if (token === '[') {
      const arraySlice = slice.slice(tokenPos);
      const textBlockMatch = /"type"\s*:\s*"text"[\s\S]{0,120}?"text"\s*:\s*"/.exec(arraySlice);
      if (textBlockMatch) {
        text = readTruncatedJsonString(
          arraySlice,
          textBlockMatch.index + textBlockMatch[0].length - 1,
        )?.trim();
      }
    }
  }

  return {
    ...(cwd ? { cwd } : {}),
    ...(text && isClaudeUserPromptText(text) ? { text: unquoteFilePaths(text) } : {}),
  };
}

function inspectClaudeSummaryRecord(
  acc: ClaudeSummaryAcc,
  record: Record<string, unknown>,
  fromTail: boolean,
): void {
  const type = stringValue(record.type);
  const recCwd = stringValue(record.cwd);
  if (recCwd && !acc.cwd) acc.cwd = recCwd;

  if (type === 'custom-title') {
    acc.customTitle = stringValue(record.customTitle) ?? acc.customTitle;
    return;
  }
  if (type === 'summary') {
    acc.summaryTitle = stringValue(record.summary) ?? acc.summaryTitle;
    return;
  }
  if (isClaudeNonHumanUserRecord(record)) return;

  const message = objectValue(record.message);
  if (!message) return;
  if (type === 'user') {
    if (record.toolUseResult !== undefined) return;
    if (!fromTail && !acc.firstUserText) {
      const text = extractClaudeUserText(message.content);
      if (text) acc.firstUserText = text;
    } else if (fromTail && !acc.tailUserText) {
      const text = extractClaudeUserText(message.content);
      if (text) acc.tailUserText = text;
    }
  } else if (type === 'assistant') {
    acc.modelId = isUsableClaudeModel(stringValue(message.model)) ?? acc.modelId;
  }
}

async function summarizeClaudeSessionFile(
  file: ScannedFile,
): Promise<NativeSessionCandidate | null> {
  const cached = getCachedSummary(file.path, file.mtimeMs, file.size);
  if (cached.hit) return cached.candidate;
  const candidate = await summarizeClaudeSessionFileUncached(file);
  setCachedSummary(file.path, file.mtimeMs, file.size, candidate);
  return candidate;
}

async function summarizeClaudeSessionFileUncached(
  file: ScannedFile,
): Promise<NativeSessionCandidate | null> {
  let headLines: string[];
  let tailLines: string[];
  let truncatedHeadLine: string | undefined;
  try {
    ({ headLines, tailLines, truncatedHeadLine } = await readHeadAndTailLines(
      file.path,
      file.size,
      CLAUDE_HEAD_BYTES,
      CLAUDE_TAIL_BYTES,
    ));
  } catch {
    return null;
  }

  const acc: ClaudeSummaryAcc = { cwd: '' };
  for (const line of headLines) {
    const record = parseJsonLine(line);
    if (record) inspectClaudeSummaryRecord(acc, record, false);
  }
  if (!acc.firstUserText && truncatedHeadLine) {
    const extracted = extractOversizedClaudeHeadPrompt(truncatedHeadLine);
    if (extracted.cwd && !acc.cwd) acc.cwd = extracted.cwd;
    if (extracted.text) acc.firstUserText = extracted.text;
  }
  for (const line of tailLines) {
    const record = parseJsonLine(line);
    if (record) inspectClaudeSummaryRecord(acc, record, true);
  }

  const openingText = acc.firstUserText ?? acc.tailUserText;
  if (!openingText && !acc.customTitle && !acc.summaryTitle) return null;
  if (openingText?.startsWith(PROJECT_THREAD_BRIEF_PREFIX)) return null;

  const fallback = `Claude ${file.id.slice(0, 8)}`;
  const title =
    firstNonEmpty(acc.customTitle, acc.summaryTitle) ?? deriveTitle(openingText ?? '', fallback);
  const preview = openingText ? derivePreview(openingText) : undefined;

  // Always list the filename ID so claudeSessionFiles and dedupe match the file on disk
  // even for resumed/forked transcripts whose records carry an earlier sessionId.
  return {
    provider: 'claude',
    nativeSessionId: file.id,
    title,
    cwd: acc.cwd,
    updatedAt: Math.round(file.mtimeMs),
    ...(preview && preview !== title ? { preview } : {}),
    ...(acc.modelId ? { modelId: acc.modelId } : {}),
  };
}

async function listClaudeNativeSessions(
  projectsDir: string,
  scanCap: number,
  limit: number,
  canonicalCwd: string | null,
  queryLower: string,
): Promise<NativeSessionCandidate[]> {
  const files = await collectClaudeFiles(projectsDir);
  const capped = files.slice(0, scanCap);
  const out: NativeSessionCandidate[] = [];
  const batchSize = Math.max(16, Math.min(32, limit));
  for (let i = 0; i < capped.length && out.length < limit; i += batchSize) {
    const batch = capped.slice(i, i + batchSize);
    const candidates = await mapConcurrent(
      batch,
      SUMMARIZE_CONCURRENCY,
      summarizeClaudeSessionFile,
    );
    for (const candidate of candidates) {
      if (out.length >= limit) break;
      if (candidate && matchesFilter(candidate, canonicalCwd, queryLower)) out.push(candidate);
    }
  }
  return out;
}

// Every copy of a session, newest first: a moved project leaves one under each folder.
async function claudeSessionFiles(
  projectsDir: string,
  nativeSessionId: string,
): Promise<ScannedFile[]> {
  const targetName = `${nativeSessionId}.jsonl`;
  let projectDirs;
  try {
    projectDirs = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const dirNames = projectDirs.filter((d) => d.isDirectory()).map((d) => d.name);
  const matchedFiles = (
    await mapConcurrent(dirNames, STAT_CONCURRENCY, async (dirName) => {
      const candidatePath = join(projectsDir, dirName, targetName);
      try {
        const st = await stat(candidatePath);
        if (!st.isFile() || st.size < MIN_SESSION_FILE_BYTES) return null;
        return {
          path: candidatePath,
          id: nativeSessionId,
          mtimeMs: st.mtimeMs,
          size: st.size,
        };
      } catch {
        return null;
      }
    })
  ).filter((item): item is ScannedFile => item !== null);
  return matchedFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

async function lookupClaudeSessionById(
  projectsDir: string,
  nativeSessionId: string,
): Promise<NativeSessionCandidate[]> {
  if (nativeSessionId.startsWith('agent-')) return [];
  for (const file of await claudeSessionFiles(projectsDir, nativeSessionId)) {
    const candidate = await summarizeClaudeSessionFile(file);
    if (candidate) return [candidate];
  }
  return [];
}

function convertClaudeToolResultContent(content: unknown): string {
  if (typeof content === 'string') return truncateToolOutput(content);
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const entry of content) {
    const block = objectValue(entry);
    if (block?.type === 'text') {
      const text = stringValue(block.text);
      if (text) parts.push(text);
    }
  }
  return truncateToolOutput(parts.join('\n'));
}

function convertClaudeUserBlocks(
  content: unknown,
  options?: { isToolResultRecord?: boolean },
): {
  blocks: Record<string, unknown>[];
  firstPromptText?: string;
} {
  const isToolResultRecord = options?.isToolResultRecord === true;
  const blocks: Record<string, unknown>[] = [];
  let firstPromptText: string | undefined;
  if (typeof content === 'string') {
    if (isToolResultRecord) return { blocks };
    const trimmed = unquoteFilePaths(content.trim());
    if (isClaudeUserPromptText(trimmed)) {
      firstPromptText = trimmed;
      blocks.push({ type: 'text', text: trimmed });
    }
    return { blocks, ...(firstPromptText ? { firstPromptText } : {}) };
  }
  if (!Array.isArray(content)) return { blocks };

  for (const item of content) {
    const block = objectValue(item);
    if (!block) continue;
    const btype = stringValue(block.type);
    if (btype === 'text') {
      if (isToolResultRecord) continue;
      const text = unquoteFilePaths(stringValue(block.text)?.trim() ?? '');
      if (text && isClaudeUserPromptText(text)) {
        firstPromptText ??= text;
        blocks.push({ type: 'text', text });
      }
    } else if (btype === 'tool_result') {
      blocks.push({
        type: 'tool_result',
        ...(stringValue(block.tool_use_id) ? { tool_use_id: block.tool_use_id } : {}),
        content: convertClaudeToolResultContent(block.content),
        ...(block.is_error === true ? { is_error: true } : {}),
      });
    }
  }
  return { blocks, ...(firstPromptText ? { firstPromptText } : {}) };
}

function convertClaudeAssistantBlocks(content: unknown): Record<string, unknown>[] {
  if (!Array.isArray(content)) return [];
  const blocks: Record<string, unknown>[] = [];
  for (const item of content) {
    const block = objectValue(item);
    if (!block) continue;
    const btype = stringValue(block.type);
    if (btype === 'text') {
      const text = stringValue(block.text);
      if (text) blocks.push({ type: 'text', text });
    } else if (btype === 'thinking') {
      const thinking = stringValue(block.thinking);
      if (thinking) blocks.push({ type: 'thinking', thinking });
    } else if (btype === 'tool_use') {
      const name = stringValue(block.name);
      if (name) {
        blocks.push({
          type: 'tool_use',
          ...(stringValue(block.id) ? { id: block.id } : {}),
          name,
          input: block.input ?? {},
        });
      }
    }
  }
  return blocks;
}

/** The newest copy that holds a conversation, as the session list offers it. */
async function locateClaudeSessionFile(
  projectsDir: string,
  nativeSessionId: string,
): Promise<ScannedFile | undefined> {
  const copies = await claudeSessionFiles(projectsDir, nativeSessionId);
  if (copies.length > 1)
    for (const copy of copies) if (await summarizeClaudeSessionFile(copy)) return copy;
  return copies.at(0);
}

/** Whether a record opens a turn. A slash command does, though its text is not shown. */
function isClaudeTurnStart(record: Record<string, unknown>): boolean {
  if (record.type !== 'user' || record.toolUseResult !== undefined) return false;
  const content = objectValue(record.message)?.content;
  return (
    extractClaudeUserText(content) !== '' ||
    (typeof content === 'string' && content.trimStart().startsWith('<command-'))
  );
}

/** Row ids are numbered by it. Rows added later get numbers no row of the chat has yet. */
function firstRowSeq(after?: NativePosition): number {
  return after ? Date.now() * 1000 : 0;
}

async function importClaudeTranscript(
  projectsDir: string,
  nativeSessionId: string,
  after?: NativePosition,
): Promise<ImportedProviderTranscript> {
  const file = await locateClaudeSessionFile(projectsDir, nativeSessionId);
  if (!file) throw new Error(`Claude Code session "${nativeSessionId}" was not found on disk.`);

  let cwd = '';
  let customTitle: string | undefined;
  let summaryTitle: string | undefined;
  let firstUserText: string | undefined;
  const settings: ImportedChatSettings = {};
  let latestTs = Math.round(file.mtimeMs);
  const messages = new BoundedTranscriptBuffer();

  let messageSeq = firstRowSeq(after);
  let isNew = after?.turnEndedAt === undefined;
  const end = await forEachJsonlLine(
    file.path,
    (line) => {
      const record = parseJsonLine(line);
      if (!record) return;
      const type = stringValue(record.type);
      const recCwd = stringValue(record.cwd);
      if (recCwd && !cwd) cwd = recCwd;
      if (type === 'custom-title') {
        customTitle = stringValue(record.customTitle) ?? customTitle;
        return;
      }
      if (type === 'summary') {
        summaryTitle = stringValue(record.summary) ?? summaryTitle;
        return;
      }
      settings.autonomyLevel =
        autonomyOfClaudeMode(record.permissionMode) ?? settings.autonomyLevel;
      if (record.permissionMode)
        settings.interactionMode = record.permissionMode === 'plan' ? 'spec' : 'auto';
      const attachment = objectValue(record.attachment)?.type;
      if (attachment === 'ultra_effort_enter') settings.ultracode = true;
      if (attachment === 'ultra_effort_exit') settings.ultracode = false;
      if (isClaudeNonHumanUserRecord(record)) return;
      if (type !== 'user' && type !== 'assistant') return;

      const message = objectValue(record.message);
      if (!message) return;
      const ts = recordTimestampMs(record.timestamp, latestTs);
      if (ts > latestTs) latestTs = ts;
      isNew ||= ts > (after?.turnEndedAt ?? 0) && isClaudeTurnStart(record);
      if (!isNew) return;
      const timestamp = new Date(ts).toISOString();
      const id = stringValue(record.uuid) ?? `import-${String(messageSeq)}`;
      messageSeq += 1;

      if (type === 'user') {
        const converted = convertClaudeUserBlocks(message.content, {
          isToolResultRecord: record.toolUseResult !== undefined,
        });
        firstUserText ??= converted.firstPromptText;
        if (converted.blocks.length > 0) {
          messages.push({
            type: 'message',
            id,
            timestamp,
            message: { role: 'user', content: converted.blocks },
          });
        }
        return;
      }

      const modelId = isUsableClaudeModel(stringValue(message.model));
      if (modelId) {
        settings.modelId = modelId;
        settings.reasoningEffort = stringValue(record.effort);
      }
      const blocks = convertClaudeAssistantBlocks(message.content);
      if (blocks.length > 0) {
        messages.push({
          type: 'message',
          id,
          timestamp,
          message: { role: 'assistant', content: blocks },
        });
      }
    },
    {
      start: after?.bytes,
      oversizedPrefixBytes: CLAUDE_HEAD_BYTES,
      onOversizedLine: (prefix) => {
        const extracted = extractOversizedClaudeHeadPrompt(prefix);
        if (extracted.cwd && !cwd) cwd = extracted.cwd;
        if (!extracted.text) return;
        const ts = extractJsonTimestampMs(prefix, latestTs);
        if (ts > latestTs) latestTs = ts;
        // Its own time is out of reach, so it never tells where a new turn starts.
        if (!isNew) return;
        const id = `import-${String(messageSeq)}`;
        messageSeq += 1;
        firstUserText ??= extracted.text;
        messages.push({
          type: 'message',
          id,
          timestamp: new Date(ts).toISOString(),
          message: {
            role: 'user',
            content: [{ type: 'text', text: `${extracted.text}\n… [truncated]` }],
          },
        });
      },
    },
  );

  if (!after && !messages.hasUser()) {
    throw new Error(`Claude Code session "${nativeSessionId}" has no importable messages.`);
  }

  const title =
    firstNonEmpty(customTitle, summaryTitle) ??
    deriveTitle(firstUserText ?? '', `Claude ${nativeSessionId.slice(0, 8)}`);

  return buildTranscriptPayload({
    appSessionId: nativeSessionId,
    providerSessionId: nativeSessionId,
    provider: 'claude',
    cwd,
    title,
    settings,
    updatedAt: latestTs,
    messageLines: messages.toJsonLines(),
    position: await nativePositionAt(file.path, end),
  });
}

// ── Codex ────────────────────────────────────────────────────────────

function isCodexBoilerplate(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed) return true;
  if (CODEX_BOILERPLATE_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) return true;
  return CODEX_RETAINED_LINE_RE.test(trimmed);
}

function isCodexSubagentMeta(payload: Record<string, unknown>): boolean {
  const source = objectValue(payload.source);
  return source?.subagent !== undefined;
}

function extractTextFromCodexContent(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    const block = objectValue(item);
    const text = stringValue(block?.text);
    if (text) parts.push(text);
  }
  return parts.join('\n').trim();
}

function isCodexNonUserContentBlock(
  index: number,
  passthroughMeta: Record<string, unknown> | undefined,
): boolean {
  if (!passthroughMeta) return false;
  const kinds = Array.isArray(passthroughMeta.content_item_kinds)
    ? passthroughMeta.content_item_kinds
    : null;
  if (kinds && index < kinds.length) {
    const kind = stringValue(kinds[index]);
    if (kind && kind !== 'user.text') return true;
  }
  const itemMeta = Array.isArray(passthroughMeta.content_item_metadata)
    ? passthroughMeta.content_item_metadata
    : null;
  if (itemMeta && index < itemMeta.length) {
    const prov = objectValue(objectValue(itemMeta[index])?.provenance);
    const provType = stringValue(prov?.type);
    if (provType && provType !== 'user') return true;
  }
  return false;
}

function extractCodexUserText(content: unknown, passthroughMeta?: Record<string, unknown>): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (let i = 0; i < content.length; i += 1) {
    if (isCodexNonUserContentBlock(i, passthroughMeta)) continue;
    const block = objectValue(content[i]);
    const text = stringValue(block?.text)?.trim();
    if (!text || isCodexBoilerplate(text)) continue;
    parts.push(text);
  }
  return parts.join('\n').trim();
}

function extractCodexFirstUserText(
  type: string,
  payload: Record<string, unknown>,
): string | undefined {
  if (type === 'event_msg') {
    const ptype = stringValue(payload.type);
    if (ptype === 'user_message') {
      const msg = stringValue(payload.message)?.trim();
      return msg && !isCodexBoilerplate(msg) ? msg : undefined;
    }
    if (ptype === 'item_completed') {
      const item = objectValue(payload.item);
      if (stringValue(item?.type) !== 'UserMessage') return undefined;
      const text = extractCodexUserText(item?.content);
      return text || undefined;
    }
    return undefined;
  }
  if (
    type === 'response_item' &&
    stringValue(payload.type) === 'message' &&
    stringValue(payload.role) === 'user'
  ) {
    const text = extractCodexUserText(
      payload.content,
      objectValue(payload.internal_chat_message_metadata_passthrough),
    );
    return text || undefined;
  }
  return undefined;
}

// Walks ~/.codex/sessions/YYYY/MM/DD in descending chronological order,
// batching directory reads and stats so unfiltered listing touches only the
// newest date folders needed to fill the result cap.
async function walkCodexFilesInOrder(
  sessionsDir: string,
  onBatch: (files: ScannedCodexFile[]) => Promise<boolean>,
): Promise<void> {
  if (!existsSync(sessionsDir)) return;
  let stop = false;

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4 || stop) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    const jsonlPaths: string[] = [];
    const subDirs: string[] = [];
    for (const entry of entries) {
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) subDirs.push(entryPath);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) jsonlPaths.push(entryPath);
    }
    if (jsonlPaths.length > 0) {
      const statted = (
        await mapConcurrent(jsonlPaths, STAT_CONCURRENCY, async (entryPath) => {
          try {
            const st = await stat(entryPath);
            if (st.size < MIN_SESSION_FILE_BYTES) return null;
            return { path: entryPath, mtimeMs: st.mtimeMs, size: st.size };
          } catch {
            return null;
          }
        })
      ).filter((item): item is ScannedCodexFile => item !== null);
      if (statted.length > 0) {
        statted.sort((a, b) => b.mtimeMs - a.mtimeMs);
        stop = await onBatch(statted);
      }
    }
    for (const subDir of subDirs) {
      if (stop) break;
      await walk(subDir, depth + 1);
    }
  };

  await walk(sessionsDir, 0);
}

function parseOversizedCodexHeadPrompt(
  line: string,
): { target: 'response' | 'item' | 'legacy'; text: string } | undefined {
  const payloadMatch = /"payload"\s*:\s*\{/.exec(line);
  if (!payloadMatch) return undefined;
  const header = line.slice(0, payloadMatch.index);
  const payloadSlice = line.slice(payloadMatch.index + payloadMatch[0].length);

  let target: 'response' | 'item' | 'legacy' | undefined;
  let text: string | undefined;
  if (/"type"\s*:\s*"event_msg"/.test(header)) {
    const userMsgMatch = /"type"\s*:\s*"user_message"[\s\S]{0,120}?"message"\s*:\s*"/.exec(
      payloadSlice,
    );
    if (userMsgMatch) {
      target = 'legacy';
      text = readTruncatedJsonString(
        payloadSlice,
        userMsgMatch.index + userMsgMatch[0].length - 1,
      )?.trim();
    } else if (
      /"type"\s*:\s*"item_completed"/.test(payloadSlice.slice(0, 256)) &&
      /"type"\s*:\s*"UserMessage"/.test(payloadSlice.slice(0, 512))
    ) {
      target = 'item';
      const contentMatch = /"content"\s*:\s*\[/.exec(payloadSlice.slice(0, 1024));
      if (contentMatch) {
        const arraySlice = payloadSlice.slice(contentMatch.index + contentMatch[0].length);
        const textMatch = /"text"\s*:\s*"/.exec(arraySlice.slice(0, 512));
        if (textMatch) {
          text = readTruncatedJsonString(
            arraySlice,
            textMatch.index + textMatch[0].length - 1,
          )?.trim();
        }
      }
    }
  } else if (
    /"type"\s*:\s*"response_item"/.test(header) &&
    /"type"\s*:\s*"message"/.test(payloadSlice.slice(0, 256)) &&
    /"role"\s*:\s*"user"/.test(payloadSlice.slice(0, 256))
  ) {
    target = 'response';
    const contentMatch = /"content"\s*:\s*\[/.exec(payloadSlice.slice(0, 512));
    if (contentMatch) {
      const arraySlice = payloadSlice.slice(contentMatch.index + contentMatch[0].length);
      const textMatch = /"text"\s*:\s*"/.exec(arraySlice.slice(0, 512));
      if (textMatch) {
        text = readTruncatedJsonString(
          arraySlice,
          textMatch.index + textMatch[0].length - 1,
        )?.trim();
      }
    }
  }

  return target && text && !isCodexBoilerplate(text) ? { target, text } : undefined;
}

function extractOversizedCodexHeadPrompt(line: string): string | undefined {
  return parseOversizedCodexHeadPrompt(line)?.text;
}

async function summarizeCodexSessionFile(
  file: ScannedCodexFile,
): Promise<NativeSessionCandidate | null> {
  const cached = getCachedSummary(file.path, file.mtimeMs, file.size);
  if (cached.hit) return cached.candidate;
  const candidate = await summarizeCodexSessionFileUncached(file);
  setCachedSummary(file.path, file.mtimeMs, file.size, candidate);
  return candidate;
}

async function summarizeCodexSessionFileUncached(
  file: ScannedCodexFile,
): Promise<NativeSessionCandidate | null> {
  let headLines: string[];
  let truncatedHeadLine: string | undefined;
  try {
    ({ headLines, truncatedHeadLine } = await readHeadAndTailLines(
      file.path,
      file.size,
      CODEX_HEAD_BYTES,
    ));
  } catch {
    return null;
  }

  let threadId: string | undefined;
  let cwd = '';
  let modelId: string | undefined;
  let firstUserText: string | undefined;
  let isSubagent = false;

  for (const line of headLines) {
    const record = parseJsonLine(line);
    const type = stringValue(record?.type);
    const payload = objectValue(record?.payload);
    if (!type || !payload) continue;

    if (type === 'session_meta') {
      if (isCodexSubagentMeta(payload)) {
        isSubagent = true;
        break;
      }
      threadId = stringValue(payload.id) ?? threadId;
      cwd = stringValue(payload.cwd) ?? cwd;
    } else if (type === 'turn_context') {
      modelId = stringValue(payload.model) ?? modelId;
    } else {
      firstUserText ??= extractCodexFirstUserText(type, payload);
    }
  }

  if (isSubagent) return null;

  if (!firstUserText && truncatedHeadLine) {
    firstUserText = extractOversizedCodexHeadPrompt(truncatedHeadLine);
  }

  if (!isSafeNativeSessionId(threadId) || !firstUserText) return null;
  if (firstUserText.startsWith(PROJECT_THREAD_BRIEF_PREFIX)) return null;

  const title = deriveTitle(firstUserText, `Codex ${threadId.slice(0, 8)}`);
  const preview = derivePreview(firstUserText);

  return {
    provider: 'codex',
    nativeSessionId: threadId,
    title,
    cwd,
    updatedAt: Math.round(file.mtimeMs),
    ...(preview && preview !== title ? { preview } : {}),
    ...(modelId ? { modelId } : {}),
  };
}

async function listCodexNativeSessions(
  sessionsDir: string,
  scanCap: number,
  limit: number,
  canonicalCwd: string | null,
  queryLower: string,
): Promise<NativeSessionCandidate[]> {
  const out: NativeSessionCandidate[] = [];
  let inspected = 0;
  const batchSize = Math.max(16, Math.min(32, limit));

  await walkCodexFilesInOrder(sessionsDir, async (dirFiles) => {
    for (
      let i = 0;
      i < dirFiles.length && out.length < limit && inspected < scanCap;
      i += batchSize
    ) {
      const remaining = Math.min(batchSize, scanCap - inspected);
      const slice = dirFiles.slice(i, i + remaining);
      inspected += slice.length;
      const candidates = await mapConcurrent(
        slice,
        SUMMARIZE_CONCURRENCY,
        summarizeCodexSessionFile,
      );
      for (const candidate of candidates) {
        if (out.length >= limit) break;
        if (candidate && matchesFilter(candidate, canonicalCwd, queryLower)) out.push(candidate);
      }
    }
    return out.length >= limit || inspected >= scanCap;
  });

  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out.slice(0, limit);
}

function uuidv7DateHintDirs(sessionsDir: string, threadId: string): string[] {
  const match = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.exec(
    threadId,
  );
  if (!match) return [];
  const ms = Number.parseInt(`${match[1]}${match[2]}`, 16);
  if (!Number.isFinite(ms) || ms < 1_577_836_800_000 || ms > 4_102_444_800_000) return [];
  const dirs: string[] = [];
  const seen = new Set<string>();
  for (const offsetDays of [0, -1, 1]) {
    const d = new Date(ms + offsetDays * 86_400_000);
    const yyyy = String(d.getUTCFullYear());
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const dir = join(sessionsDir, yyyy, mm, dd);
    if (!seen.has(dir)) {
      seen.add(dir);
      dirs.push(dir);
    }
  }
  return dirs;
}

async function findCodexFileInDir(
  dir: string,
  suffix: string,
  exact: string,
): Promise<string | null> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry.isFile() && (entry.name.endsWith(suffix) || entry.name === exact)) {
      return join(dir, entry.name);
    }
  }
  return null;
}

async function locateCodexSessionFile(
  sessionsDir: string,
  threadId: string,
): Promise<string | null> {
  if (!existsSync(sessionsDir)) return null;
  const suffix = `-${threadId}.jsonl`;
  const exact = `${threadId}.jsonl`;

  for (const hintDir of uuidv7DateHintDirs(sessionsDir, threadId)) {
    const hit = await findCodexFileInDir(hintDir, suffix, exact);
    if (hit) return hit;
  }

  let found: string | null = null;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4 || found) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const subDirs: string[] = [];
    for (const entry of entries) {
      if (found) return;
      if (entry.isFile() && (entry.name.endsWith(suffix) || entry.name === exact)) {
        found = join(dir, entry.name);
        return;
      }
      if (entry.isDirectory()) subDirs.push(join(dir, entry.name));
    }
    subDirs.sort((a, b) => b.localeCompare(a));
    await mapConcurrent(subDirs, 16, async (subDir) => {
      if (!found) await walk(subDir, depth + 1);
    });
  };

  await walk(sessionsDir, 0);
  return found;
}

async function lookupCodexSessionById(
  sessionsDir: string,
  threadId: string,
): Promise<NativeSessionCandidate[]> {
  const filePath = await locateCodexSessionFile(sessionsDir, threadId);
  if (!filePath) return [];
  try {
    const st = await stat(filePath);
    if (!st.isFile() || st.size < MIN_SESSION_FILE_BYTES) return [];
    const candidate = await summarizeCodexSessionFile({
      path: filePath,
      mtimeMs: st.mtimeMs,
      size: st.size,
    });
    return candidate ? [candidate] : [];
  } catch {
    return [];
  }
}

function codexMessageLine(
  id: string,
  timestamp: string,
  role: 'user' | 'assistant',
  text: string,
): StoredMessageLine {
  return { type: 'message', id, timestamp, message: { role, content: [{ type: 'text', text }] } };
}

function parseCodexEventMessage(
  payload: Record<string, unknown>,
  timestamp: string,
  itemSeq: number,
  legacySeq: number,
): { target: 'item' | 'legacy'; line: StoredMessageLine; userText?: string } | null {
  const ptype = stringValue(payload.type);
  if (ptype === 'item_completed') {
    const item = objectValue(payload.item);
    const itemType = stringValue(item?.type);
    const itemId = stringValue(item?.id) ?? `codex-${String(itemSeq)}`;
    const text = extractTextFromCodexContent(item?.content);
    if (itemType === 'UserMessage') {
      const userText = extractCodexUserText(item?.content);
      if (userText) {
        return {
          target: 'item',
          line: codexMessageLine(itemId, timestamp, 'user', userText),
          userText,
        };
      }
      return null;
    }
    if (itemType === 'AgentMessage' && text) {
      return { target: 'item', line: codexMessageLine(itemId, timestamp, 'assistant', text) };
    }
    return null;
  }
  if (ptype === 'user_message') {
    const text = stringValue(payload.message)?.trim();
    if (text && !isCodexBoilerplate(text)) {
      return {
        target: 'legacy',
        line: codexMessageLine(`codex-u-${String(legacySeq)}`, timestamp, 'user', text),
        userText: text,
      };
    }
  } else if (ptype === 'agent_message') {
    const text = stringValue(payload.message)?.trim();
    if (text) {
      return {
        target: 'legacy',
        line: codexMessageLine(`codex-a-${String(legacySeq)}`, timestamp, 'assistant', text),
      };
    }
  }
  return null;
}

function parseCodexToolArgs(raw: unknown): unknown {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' ? parsed : { input: trimmed };
    } catch {
      return { input: trimmed };
    }
  }
  return raw && typeof raw === 'object' ? raw : {};
}

function extractCodexToolOutput(raw: unknown): string {
  if (typeof raw === 'string') return truncateToolOutput(raw);
  if (Array.isArray(raw)) {
    const parts: string[] = [];
    for (const item of raw) {
      const block = objectValue(item);
      const text = stringValue(block?.text);
      if (text) parts.push(text);
    }
    return truncateToolOutput(parts.join('\n'));
  }
  if (raw && typeof raw === 'object') {
    try {
      return truncateToolOutput(JSON.stringify(raw));
    } catch {
      return '';
    }
  }
  return '';
}

function parseCodexResponseMessage(
  payload: Record<string, unknown>,
  timestamp: string,
  seq: number,
): { line: StoredMessageLine; userText?: string } | null {
  const ptype = stringValue(payload.type);
  if (ptype === 'function_call' || ptype === 'custom_tool_call') {
    const name = stringValue(payload.name);
    if (!name) return null;
    const callId = stringValue(payload.call_id) ?? `codex-call-${String(seq)}`;
    const input = parseCodexToolArgs(ptype === 'function_call' ? payload.arguments : payload.input);
    return {
      line: {
        type: 'message',
        id: `codex-r-${String(seq)}`,
        timestamp,
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id: callId, name, input }],
        },
      },
    };
  }
  if (ptype === 'function_call_output' || ptype === 'custom_tool_call_output') {
    const callId = stringValue(payload.call_id);
    return {
      line: {
        type: 'message',
        id: `codex-r-${String(seq)}`,
        timestamp,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              ...(callId ? { tool_use_id: callId } : {}),
              content: extractCodexToolOutput(payload.output),
            },
          ],
        },
      },
    };
  }
  if (ptype !== 'message') return null;
  const role = stringValue(payload.role);
  if (role !== 'user' && role !== 'assistant') return null;
  const text =
    role === 'user'
      ? extractCodexUserText(
          payload.content,
          objectValue(payload.internal_chat_message_metadata_passthrough),
        )
      : extractTextFromCodexContent(payload.content);
  if (!text) return null;
  return {
    line: codexMessageLine(`codex-r-${String(seq)}`, timestamp, role, text),
    ...(role === 'user' ? { userText: text } : {}),
  };
}

function pickCodexMessageStream(
  responseMessages: BoundedTranscriptBuffer,
  itemCompletedMessages: BoundedTranscriptBuffer,
  legacyEventMessages: BoundedTranscriptBuffer,
): BoundedTranscriptBuffer {
  // Some Codex CLI releases omit item_completed UserMessage entries while
  // always writing full response_item messages; prefer the complete stream.
  if (responseMessages.hasUser()) return responseMessages;
  if (itemCompletedMessages.hasUser()) return itemCompletedMessages;
  return legacyEventMessages;
}

async function importCodexTranscript(
  sessionsDir: string,
  threadId: string,
  after?: NativePosition,
): Promise<ImportedProviderTranscript> {
  const filePath = await locateCodexSessionFile(sessionsDir, threadId);
  if (!filePath) throw new Error(`Codex session "${threadId}" was not found on disk.`);
  const st = await stat(filePath);

  let resolvedThreadId = threadId;
  let cwd = '';
  const settings: ImportedChatSettings = {};
  let latestTs = Math.round(st.mtimeMs);
  const itemCompletedMessages = new BoundedTranscriptBuffer();
  const legacyEventMessages = new BoundedTranscriptBuffer();
  const responseMessages = new BoundedTranscriptBuffer();
  let itemSeq = 0;
  let legacySeq = 0;
  let responseSeq = firstRowSeq(after);
  let firstUserText: string | undefined;
  let isNew = after?.turnEndedAt === undefined;

  const end = await forEachJsonlLine(
    filePath,
    (line) => {
      const record = parseJsonLine(line);
      const type = stringValue(record?.type);
      const payload = objectValue(record?.payload);
      if (!type || !payload) return;

      const ts = recordTimestampMs(record?.timestamp, latestTs);
      if (ts > latestTs) latestTs = ts;
      const timestamp = new Date(ts).toISOString();

      if (type === 'session_meta') {
        resolvedThreadId = stringValue(payload.id) ?? resolvedThreadId;
        cwd = stringValue(payload.cwd) ?? cwd;
      } else if (type === 'turn_context') {
        settings.modelId = stringValue(payload.model) ?? settings.modelId;
        settings.reasoningEffort = stringValue(payload.effort);
        settings.autonomyLevel =
          autonomyOfCodexTurn(payload.approval_policy, objectValue(payload.sandbox_policy)?.type) ??
          settings.autonomyLevel;
      } else if (type === 'event_msg') {
        const parsed = parseCodexEventMessage(payload, timestamp, itemSeq, legacySeq);
        if (parsed) {
          firstUserText ??= parsed.userText;
          if (parsed.target === 'item') {
            itemSeq += 1;
            itemCompletedMessages.push(parsed.line);
          } else {
            legacySeq += 1;
            legacyEventMessages.push(parsed.line);
          }
        }
      } else if (type === 'response_item') {
        const parsed = parseCodexResponseMessage(payload, timestamp, responseSeq);
        isNew ||= ts > (after?.turnEndedAt ?? 0) && parsed?.userText !== undefined;
        if (parsed && isNew) {
          responseSeq += 1;
          firstUserText ??= parsed.userText;
          responseMessages.push(parsed.line);
        }
      }
    },
    {
      start: after?.bytes,
      oversizedPrefixBytes: CODEX_HEAD_BYTES,
      onOversizedLine: (prefix) => {
        const parsed = parseOversizedCodexHeadPrompt(prefix);
        if (!parsed) return;
        const ts = extractJsonTimestampMs(prefix, latestTs);
        if (ts > latestTs) latestTs = ts;
        const timestamp = new Date(ts).toISOString();
        const truncatedText = `${parsed.text}\n… [truncated]`;
        firstUserText ??= parsed.text;
        if (parsed.target === 'response') {
          isNew ||= extractJsonTimestampMs(prefix, 0) > (after?.turnEndedAt ?? 0);
          if (!isNew) return;
          const id = `codex-r-${String(responseSeq)}`;
          responseSeq += 1;
          responseMessages.push(codexMessageLine(id, timestamp, 'user', truncatedText));
        } else if (parsed.target === 'item') {
          const id = `codex-${String(itemSeq)}`;
          itemSeq += 1;
          itemCompletedMessages.push(codexMessageLine(id, timestamp, 'user', truncatedText));
        } else {
          const id = `codex-e-${String(legacySeq)}`;
          legacySeq += 1;
          legacyEventMessages.push(codexMessageLine(id, timestamp, 'user', truncatedText));
        }
      },
    },
  );

  // What is left of a turn has no prompt to tell the complete stream by.
  const messages = after
    ? responseMessages
    : pickCodexMessageStream(responseMessages, itemCompletedMessages, legacyEventMessages);
  if (!after && !messages.hasUser()) {
    throw new Error(`Codex session "${threadId}" has no importable messages.`);
  }

  const appSessionId = randomUUID();
  const title = deriveTitle(firstUserText ?? '', `Codex ${resolvedThreadId.slice(0, 8)}`);

  return buildTranscriptPayload({
    appSessionId,
    providerSessionId: appSessionId,
    provider: 'codex',
    resumeId: resolvedThreadId,
    cwd,
    title,
    settings,
    updatedAt: latestTs,
    messageLines: messages.toJsonLines(),
    position: await nativePositionAt(filePath, end),
  });
}

// ── OpenCode ─────────────────────────────────────────────────────────

interface OpenCodePart {
  id: string;
  ts: number;
  data: Record<string, unknown>;
}

function openCodeModelIdFromMessage(data: Record<string, unknown>): string | undefined {
  const modelObj = objectValue(data.model);
  const providerId = stringValue(data.providerID) ?? stringValue(modelObj?.providerID);
  const modelId = stringValue(data.modelID) ?? stringValue(modelObj?.modelID);
  if (!modelId) return undefined;
  return providerId ? `${providerId}/${modelId}` : modelId;
}

function resolveOpenCodeTitle(rawTitle: string, firstUserText: string, sessionId: string): string {
  const isGenericTitle = !rawTitle || rawTitle.startsWith('New session - ');
  if (!isGenericTitle) return rawTitle;
  return deriveTitle(firstUserText, rawTitle || `OpenCode ${sessionId.slice(0, 8)}`);
}

function isOpenCodeUserPromptText(text: string): boolean {
  const trimmed = text.trimStart();
  if (!trimmed) return false;
  return !OPENCODE_NON_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function isOpenCodeUserTextPart(partData: Record<string, unknown> | null): string | null {
  if (!partData || stringValue(partData.type) !== 'text') return null;
  if (partData.synthetic === true || partData.ignored === true) return null;
  const text = stringValue(partData.text)?.trim();
  if (!text || !isOpenCodeUserPromptText(text)) return null;
  return text;
}

const OPENCODE_NONBLANK_USER_TEXT_PREDICATE = `
  json_valid(m.data)
  AND json_extract(m.data, '$.role') = 'user'
  AND json_valid(p.data)
  AND json_extract(p.data, '$.type') = 'text'
  AND json_type(p.data, '$.text') = 'text'
  AND coalesce(json_extract(p.data, '$.synthetic'), 0) != 1
  AND coalesce(json_extract(p.data, '$.ignored'), 0) != 1
  AND trim(json_extract(p.data, '$.text'), ' ' || char(9) || char(10) || char(13)) != ''
`;

function openCodeCandidateFromRow(row: Record<string, unknown>): NativeSessionCandidate | null {
  const id = stringValue(row.id);
  const updatedAt = numberValue(row.time_updated);
  if (!isSafeNativeSessionId(id) || updatedAt === undefined) return null;
  const cwd = stringValue(row.directory) ?? '';
  const rawTitle = stringValue(row.title) ?? '';
  const userPart =
    typeof row.first_user_part === 'string' ? parseJsonLine(row.first_user_part) : null;
  const firstUserText = isOpenCodeUserTextPart(userPart) ?? '';
  if (!firstUserText) return null;
  const assistantData =
    typeof row.last_assistant_msg === 'string' ? parseJsonLine(row.last_assistant_msg) : null;
  const modelId = assistantData ? openCodeModelIdFromMessage(assistantData) : undefined;
  const title = resolveOpenCodeTitle(rawTitle, firstUserText, id);
  const preview = firstUserText ? derivePreview(firstUserText) : undefined;

  return {
    provider: 'opencode',
    nativeSessionId: id,
    title,
    cwd,
    updatedAt,
    ...(preview && preview !== title ? { preview } : {}),
    ...(modelId ? { modelId } : {}),
  };
}

// OpenCode 2 moved every chat to new tables and left the old ones behind, no
// longer written. These views give the new tables the old names and shape, and
// stay in this connection. A reply's blocks are in its message or, since
// OpenCode 2 split them out, in session_part.
const OPENCODE_2_VIEWS = `
  CREATE TEMP VIEW session AS SELECT * FROM main.session_v2;
  CREATE TEMP VIEW message AS
    SELECT id, session_id, time_created, json_object(
      'role', type,
      'providerID', json_extract(data, '$.model.providerID'),
      'modelID', json_extract(data, '$.model.id'),
      'variant', json_extract(data, '$.model.variant')
    ) AS data
    FROM main.session_message
    WHERE type IN ('user', 'assistant');
  CREATE TEMP VIEW part AS
    SELECT m.id || printf('-%06d', block.key) AS id, m.id AS message_id,
           m.session_id, m.time_created,
           CASE json_extract(block.value, '$.type')
             WHEN 'tool' THEN json_object(
               'type', 'tool',
               'tool', json_extract(block.value, '$.name'),
               'callID', json_extract(block.value, '$.id'),
               'state', json_object(
                 'input', json_extract(block.value, '$.state.input'),
                 'output', (
                   SELECT group_concat(json_extract(result.value, '$.text'), char(10))
                   FROM json_each(block.value, '$.state.content') result
                 ),
                 'error', json_extract(block.value, '$.state.error.message')
               )
             )
             ELSE block.value
           END AS data
    FROM main.session_message m, json_each(
      CASE m.type
        WHEN 'user' THEN json_array(
          json_object('type', 'text', 'text', json_extract(m.data, '$.text'))
        )
        ELSE coalesce(
          nullif(json_extract(m.data, '$.content'), '[]'),
          (SELECT json_group_array(json(data) ORDER BY ordinal)
           FROM session_part WHERE message_id = m.id)
        )
      END
    ) block
    WHERE m.type IN ('user', 'assistant');
`;

function openOpenCodeDb(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 1000');
    const hasTable = (name: string) =>
      db.prepare('SELECT 1 FROM sqlite_schema WHERE name = ?').get(name) !== undefined;
    if (hasTable('session_v2')) {
      if (!hasTable('session_part'))
        db.exec('CREATE TEMP TABLE session_part (message_id, ordinal, data)');
      db.exec(OPENCODE_2_VIEWS);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

const OPENCODE_SESSION_SELECT = `
  SELECT s.id, s.title, s.directory, s.time_updated,
         (SELECT p.data
          FROM part p
          JOIN message m ON m.id = p.message_id
          WHERE p.session_id = s.id
            AND ${OPENCODE_NONBLANK_USER_TEXT_PREDICATE}
          ORDER BY p.time_created ASC, p.id ASC
          LIMIT 1) AS first_user_part,
         (SELECT m.data
          FROM message m
          WHERE m.session_id = s.id
            AND json_valid(m.data)
            AND json_extract(m.data, '$.role') = 'assistant'
          ORDER BY m.time_created DESC
          LIMIT 1) AS last_assistant_msg
  FROM session s
`;

function listOpenCodeNativeSessions(
  dbPath: string,
  scanCap: number,
  limit: number,
  canonicalCwd: string | null,
  queryLower: string,
): NativeSessionCandidate[] {
  if (!existsSync(dbPath)) return [];
  const sqlLimit =
    canonicalCwd !== null || queryLower.length > 0 ? scanCap : Math.min(scanCap, limit);
  let db: DatabaseSync | null = null;
  try {
    db = openOpenCodeDb(dbPath);
    const rows = db
      .prepare(
        `
        SELECT * FROM (
          ${OPENCODE_SESSION_SELECT}
          WHERE s.parent_id IS NULL
            AND typeof(s.id) = 'text'
            AND length(s.id) BETWEEN 1 AND 256
            AND s.id != '.'
            AND instr(s.id, '/') = 0
            AND instr(s.id, char(92)) = 0
            AND instr(s.id, '..') = 0
            AND instr(s.id, char(0)) = 0
            AND s.time_updated IS NOT NULL
          ORDER BY s.time_updated DESC
        )
        WHERE first_user_part IS NOT NULL
        LIMIT ?
      `,
      )
      .all(sqlLimit) as Record<string, unknown>[];

    const out: NativeSessionCandidate[] = [];
    for (const row of rows) {
      if (out.length >= limit) break;
      const candidate = openCodeCandidateFromRow(row);
      if (candidate && matchesFilter(candidate, canonicalCwd, queryLower)) out.push(candidate);
    }
    return out;
  } finally {
    db?.close();
  }
}

function lookupOpenCodeSessionById(
  dbPath: string,
  nativeSessionId: string,
): NativeSessionCandidate[] {
  if (!existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = openOpenCodeDb(dbPath);
    const row = db
      .prepare(
        `
        ${OPENCODE_SESSION_SELECT}
        WHERE s.id = ?
          AND s.parent_id IS NULL
          AND s.time_updated IS NOT NULL
        LIMIT 1
      `,
      )
      .get(nativeSessionId) as Record<string, unknown> | undefined;
    if (!row) return [];
    const candidate = openCodeCandidateFromRow(row);
    return candidate ? [candidate] : [];
  } finally {
    db?.close();
  }
}

function groupOpenCodeParts(rows: Record<string, unknown>[]): Map<string, OpenCodePart[]> {
  const byMessage = new Map<string, OpenCodePart[]>();
  for (const row of rows) {
    const msgId = stringValue(row.message_id);
    const rawData = stringValue(row.data);
    if (!msgId || !rawData) continue;
    const data = parseJsonLine(rawData);
    if (!data) continue;
    const bucket = byMessage.get(msgId) ?? [];
    bucket.push({
      id: stringValue(row.id) ?? '',
      ts: numberValue(row.time_created) ?? 0,
      data,
    });
    byMessage.set(msgId, bucket);
  }
  return byMessage;
}

function convertOpenCodeAssistantParts(parts: readonly OpenCodePart[]): {
  assistantBlocks: Record<string, unknown>[];
  resultBlocks: Record<string, unknown>[];
} {
  const assistantBlocks: Record<string, unknown>[] = [];
  const resultBlocks: Record<string, unknown>[] = [];
  for (const part of parts) {
    const ptype = stringValue(part.data.type);
    if (ptype === 'reasoning') {
      const thinking = stringValue(part.data.text);
      if (thinking) assistantBlocks.push({ type: 'thinking', thinking });
    } else if (ptype === 'text') {
      const text = stringValue(part.data.text);
      if (text) assistantBlocks.push({ type: 'text', text });
    } else if (ptype === 'tool') {
      const toolName = stringValue(part.data.tool) ?? 'tool';
      const callId = stringValue(part.data.callID) ?? part.id;
      const state = objectValue(part.data.state);
      assistantBlocks.push({
        type: 'tool_use',
        id: callId,
        name: toolName,
        input: state?.input ?? {},
      });
      const output = stringValue(state?.output);
      const errorText = stringValue(state?.error);
      if (output !== undefined || errorText !== undefined) {
        resultBlocks.push({
          type: 'tool_result',
          tool_use_id: callId,
          name: toolName,
          content: truncateToolOutput(errorText ?? output ?? ''),
          ...(errorText !== undefined ? { is_error: true } : {}),
        });
      }
    }
  }
  return { assistantBlocks, resultBlocks };
}

function queryOpenCodeFirstUserMessage(
  db: DatabaseSync,
  nativeSessionId: string,
): { id: string; ts: number; text: string } | undefined {
  const first = db
    .prepare(
      `SELECT m.id AS message_id, m.time_created AS time_created
       FROM part p
       JOIN message m ON m.id = p.message_id
       WHERE p.session_id = ?
         AND ${OPENCODE_NONBLANK_USER_TEXT_PREDICATE}
       ORDER BY m.time_created ASC, m.id ASC, p.time_created ASC, p.id ASC
       LIMIT 1`,
    )
    .get(nativeSessionId) as { message_id?: unknown; time_created?: unknown } | undefined;
  const id = stringValue(first?.message_id);
  if (!id) return undefined;
  const partRows = db
    .prepare(
      `SELECT data
       FROM part
       WHERE session_id = ? AND message_id = ?
       ORDER BY time_created ASC, id ASC`,
    )
    .all(nativeSessionId, id) as { data?: unknown }[];
  const text = partRows
    .map((partRow) =>
      isOpenCodeUserTextPart(typeof partRow.data === 'string' ? parseJsonLine(partRow.data) : null),
    )
    .filter((value): value is string => value !== null)
    .join('\n\n');
  if (!text) return undefined;
  return { id, ts: numberValue(first?.time_created) ?? 0, text };
}

function queryNewestOpenCodeMessages(
  db: DatabaseSync,
  nativeSessionId: string,
  maxMessages: number,
): Record<string, unknown>[] {
  const firstPage = db.prepare(
    `SELECT id, time_created, data
     FROM message
     WHERE session_id = ?
     ORDER BY time_created DESC, id DESC
     LIMIT ?`,
  );
  const nextPage = db.prepare(
    `SELECT id, time_created, data
     FROM message
     WHERE session_id = ?
       AND (time_created < ? OR (time_created = ? AND id < ?))
     ORDER BY time_created DESC, id DESC
     LIMIT ?`,
  );

  const collected: Record<string, unknown>[] = [];
  let cursorTime: number | undefined;
  let cursorId: string | undefined;

  while (collected.length < maxMessages) {
    const remaining = maxMessages - collected.length;
    const limit = Math.min(OPENCODE_MESSAGE_PAGE_SIZE, remaining);
    const page = (
      cursorTime === undefined || cursorId === undefined
        ? firstPage.all(nativeSessionId, limit)
        : nextPage.all(nativeSessionId, cursorTime, cursorTime, cursorId, limit)
    ) as Record<string, unknown>[];
    if (page.length === 0) break;
    collected.push(...page);
    if (page.length < limit) break;
    const last = page[page.length - 1];
    cursorTime = numberValue(last.time_created);
    cursorId = stringValue(last.id);
    if (cursorTime === undefined || !cursorId) break;
  }

  collected.reverse();
  return collected;
}

function importOpenCodeTranscript(
  dbPath: string,
  nativeSessionId: string,
): ImportedProviderTranscript {
  if (!existsSync(dbPath)) {
    throw new Error('OpenCode session database was not found on this machine.');
  }
  const db = openOpenCodeDb(dbPath);
  let inTransaction = false;
  try {
    // Read session, messages, and parts in one SQLite read transaction so
    // concurrent OpenCode writes cannot mix two revisions of a conversation.
    db.exec('BEGIN');
    inTransaction = true;
    const sessionRow = db
      .prepare('SELECT id, title, directory, time_updated, parent_id FROM session WHERE id = ?')
      .get(nativeSessionId) as Record<string, unknown> | undefined;
    if (!sessionRow) {
      throw new Error(`OpenCode session "${nativeSessionId}" was not found.`);
    }
    if (sessionRow.parent_id !== null && sessionRow.parent_id !== undefined) {
      throw new Error('Subagent OpenCode sessions cannot be imported as top-level chats.');
    }

    const rawTitle = stringValue(sessionRow.title) ?? '';
    let firstUserMessage =
      !rawTitle || rawTitle.startsWith('New session - ')
        ? queryOpenCodeFirstUserMessage(db, nativeSessionId)
        : undefined;
    let firstUserText = firstUserMessage?.text;
    const msgRows = queryNewestOpenCodeMessages(db, nativeSessionId, MAX_IMPORTED_MESSAGES);

    const settings: ImportedChatSettings = {};
    let latestTs = numberValue(sessionRow.time_updated) ?? Date.now();
    const messages = new BoundedTranscriptBuffer();

    for (let offset = 0; offset < msgRows.length; offset += OPENCODE_PART_BATCH_SIZE) {
      const batch = msgRows.slice(offset, offset + OPENCODE_PART_BATCH_SIZE);
      const batchIds = batch
        .map((row) => stringValue(row.id))
        .filter((id): id is string => Boolean(id));
      const partsByMessage =
        batchIds.length > 0
          ? groupOpenCodeParts(
              db
                .prepare(
                  `SELECT id, message_id, time_created, data
                   FROM part
                   WHERE session_id = ?
                     AND message_id IN (${batchIds.map(() => '?').join(', ')})
                   ORDER BY time_created ASC, id ASC`,
                )
                .all(nativeSessionId, ...batchIds),
            )
          : new Map<string, OpenCodePart[]>();

      for (const msgRow of batch) {
        const msgId = stringValue(msgRow.id);
        const rawData = stringValue(msgRow.data);
        const data = rawData ? parseJsonLine(rawData) : null;
        const role = stringValue(data?.role);
        if (!msgId || !data || (role !== 'user' && role !== 'assistant')) continue;

        const ts = numberValue(msgRow.time_created) ?? latestTs;
        if (ts > latestTs) latestTs = ts;
        const timestamp = new Date(ts).toISOString();
        const parts = partsByMessage.get(msgId) ?? [];

        if (role === 'user') {
          const text = parts
            .map((p) => isOpenCodeUserTextPart(p.data))
            .filter((value): value is string => value !== null)
            .join('\n\n');
          if (text) {
            firstUserText ??= text;
            messages.push(codexMessageLine(msgId, timestamp, 'user', text));
          }
          continue;
        }

        const modelId = openCodeModelIdFromMessage(data);
        if (modelId) {
          settings.modelId = modelId;
          settings.reasoningEffort = stringValue(data.variant);
        }
        const { assistantBlocks, resultBlocks } = convertOpenCodeAssistantParts(parts);
        if (assistantBlocks.length > 0) {
          messages.push({
            type: 'message',
            id: msgId,
            timestamp,
            message: { role: 'assistant', content: assistantBlocks },
          });
        }
        if (resultBlocks.length > 0) {
          messages.push({
            type: 'message',
            id: `${msgId}-results`,
            timestamp,
            message: { role: 'user', content: resultBlocks },
          });
        }
      }
    }

    if (!messages.hasUser()) {
      firstUserMessage ??= queryOpenCodeFirstUserMessage(db, nativeSessionId);
      if (firstUserMessage) {
        firstUserText ??= firstUserMessage.text;
        const ts = firstUserMessage.ts > 0 ? firstUserMessage.ts : latestTs;
        messages.setFallbackUserPrompt(
          codexMessageLine(
            firstUserMessage.id,
            new Date(ts).toISOString(),
            'user',
            firstUserMessage.text,
          ),
        );
      }
    }

    db.exec('COMMIT');
    inTransaction = false;

    if (!messages.hasUser()) {
      throw new Error(`OpenCode session "${nativeSessionId}" has no importable messages.`);
    }

    const title = resolveOpenCodeTitle(rawTitle, firstUserText ?? '', nativeSessionId);
    const cwd = stringValue(sessionRow.directory) ?? '';

    return buildTranscriptPayload({
      appSessionId: nativeSessionId,
      providerSessionId: nativeSessionId,
      provider: 'opencode',
      cwd,
      title,
      settings,
      updatedAt: latestTs,
      messageLines: messages.toJsonLines(),
    });
  } finally {
    if (inTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure while closing a read-only handle.
      }
    }
    db.close();
  }
}

// ── Droid CLI ────────────────────────────────────────────────────────

function droidDirectorySlug(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

async function collectDroidFiles(
  roots: readonly { root: string; droidProfile?: DroidProfile }[],
  preferredSlug: string | null,
): Promise<ScannedDroidFile[]> {
  const pending: {
    path: string;
    id: string;
    droidProfile?: DroidProfile;
    priority: number;
  }[] = [];

  const walk = async (
    dir: string,
    depth: number,
    droidProfile: DroidProfile | undefined,
    priority: number,
  ): Promise<void> => {
    if (depth > 4) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const subDirs: { path: string; nextPriority: number }[] = [];
    for (const entry of entries) {
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        subDirs.push({
          path: entryPath,
          nextPriority: preferredSlug && entry.name === preferredSlug ? 0 : priority,
        });
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const id = entry.name.slice(0, -'.jsonl'.length);
        if (!isSafeNativeSessionId(id)) continue;
        pending.push({
          path: entryPath,
          id,
          ...(droidProfile ? { droidProfile } : {}),
          priority,
        });
      }
    }
    await mapConcurrent(subDirs, 16, ({ path: subPath, nextPriority }) =>
      walk(subPath, depth + 1, droidProfile, nextPriority),
    );
  };

  await Promise.all(
    roots.map(({ root, droidProfile }) =>
      existsSync(root) ? walk(root, 0, droidProfile, 1) : Promise.resolve(),
    ),
  );

  const statted = await mapConcurrent(pending, STAT_CONCURRENCY, async (entry) => {
    try {
      const st = await stat(entry.path);
      if (st.size < MIN_SESSION_FILE_BYTES) return null;
      return {
        path: entry.path,
        id: entry.id,
        mtimeMs: st.mtimeMs,
        size: st.size,
        ...(entry.droidProfile ? { droidProfile: entry.droidProfile } : {}),
        priority: entry.priority,
      };
    } catch {
      return null;
    }
  });
  const results = statted.filter((item): item is ScannedDroidFile => item !== null);
  results.sort(compareDroidFiles);
  return results;
}

function compareDroidCanonicalPeers(
  a: Pick<ScannedDroidFile, 'mtimeMs' | 'path'>,
  b: Pick<ScannedDroidFile, 'mtimeMs' | 'path'>,
): number {
  return b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path);
}

function compareDroidFiles(
  a: Pick<ScannedDroidFile, 'priority' | 'mtimeMs' | 'droidProfile' | 'path'>,
  b: Pick<ScannedDroidFile, 'priority' | 'mtimeMs' | 'droidProfile' | 'path'>,
): number {
  return (
    a.priority - b.priority ||
    b.mtimeMs - a.mtimeMs ||
    (a.droidProfile ? 1 : 0) - (b.droidProfile ? 1 : 0) ||
    a.path.localeCompare(b.path)
  );
}

function adjacentSettingsMtimeMs(jsonlPath: string): number {
  try {
    return statSync(`${jsonlPath.slice(0, -'.jsonl'.length)}.settings.json`).mtimeMs;
  } catch {
    return 0;
  }
}

function summarizeDroidSessionFile(file: ScannedDroidFile): NativeSessionCandidate | null {
  const settingsMtimeMs = adjacentSettingsMtimeMs(file.path);
  const cached = getCachedSummary(file.path, file.mtimeMs, file.size, settingsMtimeMs);
  if (cached.hit) return cached.candidate;

  let head;
  try {
    head = readSessionFileHead(file.path, file.size);
  } catch {
    setCachedSummary(file.path, file.mtimeMs, file.size, null, settingsMtimeMs);
    return null;
  }
  const start = head.start;
  if (
    !start ||
    !head.hasCompletedConversation ||
    head.isProjectThread ||
    isBotTranscriptStart(start) ||
    start.callingSessionId ||
    start.callingToolUseId ||
    start.decompSessionType === 'worker' ||
    start.decompSessionType === 'validator' ||
    (start.provider && start.provider !== 'droid') ||
    hasSessionTag(readAdjacentSessionSettings(file.path), PROJECT_THREAD_TAG)
  ) {
    setCachedSummary(file.path, file.mtimeMs, file.size, null, settingsMtimeMs);
    return null;
  }

  const title = firstNonEmpty(start.sessionTitle, start.title) ?? `Droid ${file.id.slice(0, 8)}`;
  const candidate: NativeSessionCandidate = {
    provider: 'droid',
    nativeSessionId: file.id,
    title,
    cwd: start.cwd ?? '',
    updatedAt: Math.round(file.mtimeMs),
    ...(file.droidProfile ? { droidProfile: file.droidProfile } : {}),
  };
  setCachedSummary(file.path, file.mtimeMs, file.size, candidate, settingsMtimeMs);
  return candidate;
}

async function statDroidCandidatePath(
  filePath: string,
  nativeSessionId: string,
  droidProfile: DroidProfile | undefined,
): Promise<ScannedDroidFile | null> {
  try {
    const st = await stat(filePath);
    if (!st.isFile() || st.size < MIN_SESSION_FILE_BYTES) return null;
    return {
      path: filePath,
      id: nativeSessionId,
      mtimeMs: st.mtimeMs,
      size: st.size,
      ...(droidProfile ? { droidProfile } : {}),
      priority: 1,
    };
  } catch {
    return null;
  }
}

async function locateDroidExactInRoot(
  root: string,
  droidProfile: DroidProfile | undefined,
  nativeSessionId: string,
): Promise<NativeSessionCandidate | null> {
  if (!existsSync(root)) return null;
  const targetName = `${nativeSessionId}.jsonl`;
  let rootEntries;
  try {
    rootEntries = await readdir(root, { withFileTypes: true });
  } catch {
    return null;
  }

  // Fast path: check <root>/<id>.jsonl and <root>/<slug>/<id>.jsonl via direct
  // stat without listing the contents of slug directories.
  const childDirs = rootEntries.filter((e) => e.isDirectory()).map((e) => join(root, e.name));
  const fastPaths = [join(root, targetName), ...childDirs.map((dir) => join(dir, targetName))];
  const fastHits = (
    await mapConcurrent(fastPaths, STAT_CONCURRENCY, (p) =>
      statDroidCandidatePath(p, nativeSessionId, droidProfile),
    )
  ).filter((item): item is ScannedDroidFile => item !== null);

  if (fastHits.length > 0) {
    fastHits.sort(compareDroidCanonicalPeers);
    for (const file of fastHits) {
      const candidate = summarizeDroidSessionFile(file);
      if (candidate) return candidate;
    }
  }

  // Fallback for nested directories (depth 2..4): walk subdirectories only.
  const deepHits: ScannedDroidFile[] = [];
  const walkDeep = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const subDirs = entries.filter((e) => e.isDirectory()).map((e) => join(dir, e.name));
    if (subDirs.length === 0) return;
    const hits = (
      await mapConcurrent(subDirs, STAT_CONCURRENCY, (subDir) =>
        statDroidCandidatePath(join(subDir, targetName), nativeSessionId, droidProfile),
      )
    ).filter((item): item is ScannedDroidFile => item !== null);
    deepHits.push(...hits);
    if (depth < 4) {
      await mapConcurrent(subDirs, 16, (subDir) => walkDeep(subDir, depth + 1));
    }
  };

  await mapConcurrent(childDirs, 16, (dir) => walkDeep(dir, 2));
  if (deepHits.length === 0) return null;
  deepHits.sort(compareDroidCanonicalPeers);
  for (const file of deepHits) {
    const candidate = summarizeDroidSessionFile(file);
    if (candidate) return candidate;
  }
  return null;
}

async function lookupDroidSessionsById(
  sources: NativeSessionSources,
  nativeSessionId: string,
): Promise<NativeSessionCandidate[]> {
  const roots: { root: string; droidProfile?: DroidProfile }[] = [
    { root: sources.droidMainSessionsDir },
    ...sources.droidAltRoots.map(({ profile, root }) => ({ root, droidProfile: profile })),
  ];
  const matches = (
    await Promise.all(
      roots.map(({ root, droidProfile }) =>
        locateDroidExactInRoot(root, droidProfile, nativeSessionId),
      ),
    )
  ).filter((item): item is NativeSessionCandidate => item !== null);
  matches.sort((a, b) => b.updatedAt - a.updatedAt);
  return matches;
}

async function listDroidNativeSessions(
  sources: NativeSessionSources,
  scanCap: number,
  limit: number,
  canonicalCwd: string | null,
  queryLower: string,
): Promise<NativeSessionCandidate[]> {
  const roots: { root: string; droidProfile?: DroidProfile }[] = [
    { root: sources.droidMainSessionsDir },
    ...sources.droidAltRoots.map(({ profile, root }) => ({ root, droidProfile: profile })),
  ];
  const preferredSlug = canonicalCwd ? droidDirectorySlug(canonicalCwd) : null;
  const files = await collectDroidFiles(roots, preferredSlug);
  const peersByProfileId = new Map<string, ScannedDroidFile[]>();
  const profileKey = (droidProfile: DroidProfile | undefined, id: string): string =>
    `${droidProfile ?? ''}:${id}`;
  for (const file of files) {
    const key = profileKey(file.droidProfile, file.id);
    const bucket = peersByProfileId.get(key) ?? [];
    bucket.push(file);
    peersByProfileId.set(key, bucket);
  }
  for (const bucket of peersByProfileId.values()) {
    if (bucket.length > 1) bucket.sort(compareDroidCanonicalPeers);
  }

  const out: NativeSessionCandidate[] = [];
  const deferred: {
    priority: number;
    mtimeMs: number;
    droidProfile?: DroidProfile;
    path: string;
    candidate: NativeSessionCandidate;
  }[] = [];
  const resolvedIds = new Set<string>();
  const checkedPaths = new Set<string>();
  let inspected = 0;

  const inspectCanonicalPeer = async (
    peers: readonly ScannedDroidFile[],
  ): Promise<{ file: ScannedDroidFile; candidate: NativeSessionCandidate } | null> => {
    for (const peer of peers) {
      if (inspected >= scanCap) break;
      if (checkedPaths.has(peer.path)) continue;
      checkedPaths.add(peer.path);
      inspected += 1;
      if (inspected % 16 === 0) await yieldToEventLoop();
      const candidate = summarizeDroidSessionFile(peer);
      if (candidate) return { file: peer, candidate };
    }
    return null;
  };

  const drainDeferredBefore = (cursor: ScannedDroidFile | null): void => {
    if (deferred.length === 0 || out.length >= limit) return;
    deferred.sort(compareDroidFiles);
    let kept = 0;
    for (const entry of deferred) {
      if (out.length < limit && (cursor === null || compareDroidFiles(entry, cursor) <= 0)) {
        out.push(entry.candidate);
      } else {
        deferred[kept] = entry;
        kept += 1;
      }
    }
    deferred.length = kept;
  };

  for (const file of files) {
    drainDeferredBefore(file);
    if (out.length >= limit || inspected >= scanCap) break;
    if (resolvedIds.has(file.id) || checkedPaths.has(file.path)) continue;
    // Once we passed priority-0 matching slug dirs for a cwd filter, stop if
    // we've already checked plenty of non-matching directories.
    if (preferredSlug && file.priority > 0 && inspected >= 80 && out.length + deferred.length > 0) {
      break;
    }

    if (file.droidProfile) {
      const mainPeers = peersByProfileId.get(profileKey(undefined, file.id));
      const mainWinner = mainPeers ? await inspectCanonicalPeer(mainPeers) : null;
      if (mainWinner) {
        resolvedIds.add(file.id);
        if (matchesFilter(mainWinner.candidate, canonicalCwd, queryLower)) {
          // Defer Main to its own (priority, mtimeMs) position so an older Main
          // peer cannot crowd out newer sessions when limit is small.
          deferred.push({
            priority: mainWinner.file.priority,
            mtimeMs: mainWinner.file.mtimeMs,
            path: mainWinner.file.path,
            candidate: mainWinner.candidate,
          });
        }
        continue;
      }
      if (inspected >= scanCap) continue;
    }

    const peers = peersByProfileId.get(profileKey(file.droidProfile, file.id)) ?? [file];
    const winner = await inspectCanonicalPeer(peers);
    if (!winner) continue;
    resolvedIds.add(file.id);
    if (!matchesFilter(winner.candidate, canonicalCwd, queryLower)) continue;
    const rankedEntry = {
      priority: Math.min(file.priority, winner.file.priority),
      mtimeMs: winner.file.mtimeMs,
      ...(winner.file.droidProfile ? { droidProfile: winner.file.droidProfile } : {}),
      path: winner.file.path,
      candidate: winner.candidate,
    };
    if (compareDroidFiles(rankedEntry, file) <= 0) {
      out.push(winner.candidate);
    } else {
      deferred.push(rankedEntry);
    }
  }
  drainDeferredBefore(null);
  return out;
}

export function locateNativeDroidSessionFile(
  nativeSessionId: string,
  droidProfile?: DroidProfile,
  overrides?: Partial<NativeSessionSources>,
): { path: string; droidProfile?: DroidProfile } | null {
  if (!isSafeNativeSessionId(nativeSessionId)) return null;
  const sources = resolveSources(overrides);
  const targetName = `${nativeSessionId}.jsonl`;
  const roots: { root: string; droidProfile?: DroidProfile }[] = droidProfile
    ? sources.droidAltRoots
        .filter((entry) => entry.profile === droidProfile)
        .map((entry) => ({ root: entry.root, droidProfile: entry.profile }))
    : [{ root: sources.droidMainSessionsDir }];

  const matches: ScannedDroidFile[] = [];
  const collectMatches = (dir: string, depth: number, profile: DroidProfile | undefined): void => {
    if (depth > 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const entryPath = join(dir, entry.name);
      if (entry.isFile() && entry.name === targetName) {
        try {
          const st = statSync(entryPath);
          matches.push({
            path: entryPath,
            id: nativeSessionId,
            mtimeMs: st.mtimeMs,
            size: st.size,
            ...(profile ? { droidProfile: profile } : {}),
            priority: 1,
          });
        } catch {
          continue;
        }
      } else if (entry.isDirectory()) {
        collectMatches(entryPath, depth + 1, profile);
      }
    }
  };

  for (const { root, droidProfile: profile } of roots) {
    if (!existsSync(root)) continue;
    collectMatches(root, 0, profile);
  }
  if (matches.length === 0) return null;

  matches.sort(compareDroidCanonicalPeers);
  const eligible = matches.find(
    (file) => file.size >= MIN_SESSION_FILE_BYTES && summarizeDroidSessionFile(file) !== null,
  );
  const chosen = eligible ?? matches[0];
  return {
    path: chosen.path,
    ...(chosen.droidProfile ? { droidProfile: chosen.droidProfile } : {}),
  };
}

// Direct lookup across main and alt Droid roots for an ID whose profile is not
// stored (such as an entry migrated from chat-organization.json on upgrade).
export function locateAnyNativeDroidSessionFile(
  nativeSessionId: string,
  overrides?: Partial<NativeSessionSources>,
): { path: string; droidProfile?: DroidProfile } | null {
  const main = locateNativeDroidSessionFile(nativeSessionId, undefined, overrides);
  if (main) return main;
  const sources = resolveSources(overrides);
  for (const { profile } of sources.droidAltRoots) {
    const alt = locateNativeDroidSessionFile(nativeSessionId, profile, overrides);
    if (alt) return alt;
  }
  return null;
}

// ── Public API ───────────────────────────────────────────────────────

export function buildTranscriptPayload(input: {
  appSessionId: string;
  providerSessionId: string;
  provider: Exclude<NativeImportProvider, 'droid'>;
  resumeId?: string;
  cwd: string;
  title: string;
  settings: ImportedChatSettings;
  updatedAt: number;
  messageLines: string[];
  position?: NativePosition;
}): ImportedProviderTranscript {
  const head = {
    type: 'session_start',
    id: input.appSessionId,
    provider: input.provider,
    cwd: input.cwd,
    title: input.title,
    interactionMode: 'auto',
    permissionSemanticsRevision: PERMISSION_SEMANTICS_REVISION,
    ...(input.resumeId ? { resumeId: input.resumeId } : {}),
    ...(input.provider === 'codex' ? { canvasTools: 'none' } : {}),
    ...input.settings,
    autonomyLevel: input.settings.autonomyLevel ?? 'low',
  };
  return {
    appSessionId: input.appSessionId,
    providerSessionId: input.providerSessionId,
    provider: input.provider,
    ...(input.resumeId ? { resumeId: input.resumeId } : {}),
    cwd: input.cwd,
    title: input.title,
    ...(input.settings.modelId ? { modelId: input.settings.modelId } : {}),
    updatedAt: input.updatedAt,
    lines: [JSON.stringify(head), ...input.messageLines],
    ...(input.position ? { position: input.position } : {}),
  };
}

export function attachExistingSessionIds(
  candidates: NativeSessionCandidate[],
  findExistingAppSessionId: NativeSessionLookup | undefined,
): NativeSessionCandidate[] {
  if (!findExistingAppSessionId) return candidates;
  return candidates.map((candidate) => {
    const existingAppSessionId = findExistingAppSessionId({
      provider: candidate.provider,
      nativeSessionId: candidate.nativeSessionId,
      ...(candidate.droidProfile ? { droidProfile: candidate.droidProfile } : {}),
    });
    return existingAppSessionId ? { ...candidate, existingAppSessionId } : candidate;
  });
}

async function lookupProviderById(
  provider: FileImportProvider,
  nativeSessionId: string,
  sources: NativeSessionSources,
  strictOpenCode: boolean,
): Promise<NativeSessionCandidate[]> {
  if (provider === 'claude') {
    return lookupClaudeSessionById(sources.claudeProjectsDir, nativeSessionId);
  }
  if (provider === 'codex') {
    return lookupCodexSessionById(sources.codexSessionsDir, nativeSessionId);
  }
  if (provider === 'opencode') {
    await yieldToEventLoop();
    try {
      return lookupOpenCodeSessionById(sources.opencodeDbPath, nativeSessionId);
    } catch (error) {
      if (strictOpenCode) throw error;
      console.warn(`OpenCode exact session lookup failed: ${errMsg(error)}`);
      return [];
    }
  }
  return lookupDroidSessionsById(sources, nativeSessionId);
}

export async function listNativeSessions(
  options: ListNativeSessionsOptions = {},
  overrides?: Partial<NativeSessionSources>,
): Promise<NativeSessionCandidate[]> {
  const sources = resolveSources(overrides);
  const limit = options.limit ?? NATIVE_LIST_LIMIT;
  const rawQuery = (options.query ?? '').trim();
  const parsedLookup = rawQuery ? parseNativeSessionLookup(rawQuery) : null;

  if (parsedLookup) {
    const named = options.provider ?? parsedLookup.provider;
    const asked: readonly NativeImportProvider[] = named ? [named] : NATIVE_IMPORT_PROVIDERS;
    const checkedProviders = asked.filter(isFileImport);
    const strictOpenCode = checkedProviders.length === 1 && checkedProviders[0] === 'opencode';
    const perProvider = await Promise.all(
      checkedProviders.map((provider) =>
        lookupProviderById(provider, parsedLookup.nativeSessionId, sources, strictOpenCode),
      ),
    );
    const all = perProvider.flat();
    all.sort((a, b) => b.updatedAt - a.updatedAt);
    return attachExistingSessionIds(all.slice(0, limit), options.findExistingAppSessionId);
  }

  const canonicalCwd = options.cwd ? canonicalPath(options.cwd) : null;
  const queryLower = rawQuery.toLowerCase();
  const hasFilter = canonicalCwd !== null || queryLower.length > 0;
  const scanCap = hasFilter ? FILTERED_SCAN_CAP_PER_PROVIDER : DEFAULT_SCAN_CAP_PER_PROVIDER;
  const providers = options.provider
    ? [options.provider]
    : NATIVE_IMPORT_PROVIDERS.filter(isFileImport);

  const perProvider = await Promise.all(
    providers.map(async (provider) => {
      if (provider === 'claude') {
        return listClaudeNativeSessions(
          sources.claudeProjectsDir,
          scanCap,
          limit,
          canonicalCwd,
          queryLower,
        );
      }
      if (provider === 'codex') {
        return listCodexNativeSessions(
          sources.codexSessionsDir,
          scanCap,
          limit,
          canonicalCwd,
          queryLower,
        );
      }
      if (provider === 'opencode') {
        await yieldToEventLoop();
        try {
          return listOpenCodeNativeSessions(
            sources.opencodeDbPath,
            scanCap,
            limit,
            canonicalCwd,
            queryLower,
          );
        } catch (error) {
          if (options.provider === 'opencode') throw error;
          console.warn(`OpenCode native session scan failed: ${errMsg(error)}`);
          return [];
        } finally {
          await yieldToEventLoop();
        }
      }
      return listDroidNativeSessions(sources, scanCap, limit, canonicalCwd, queryLower);
    }),
  );

  const all = perProvider.flat();
  all.sort((a, b) => b.updatedAt - a.updatedAt);
  return attachExistingSessionIds(all.slice(0, limit), options.findExistingAppSessionId);
}

/** The file Claude Code or Codex keeps a session in. */
export async function locateNativeSessionFile(
  provider: 'claude' | 'codex',
  nativeSessionId: string,
  overrides?: Partial<NativeSessionSources>,
): Promise<string | undefined> {
  const sources = resolveSources(overrides);
  return provider === 'claude'
    ? (await locateClaudeSessionFile(sources.claudeProjectsDir, nativeSessionId))?.path
    : ((await locateCodexSessionFile(sources.codexSessionsDir, nativeSessionId)) ?? undefined);
}

/** With `after`, only the turns a Claude or Codex session took since that position. */
export async function buildImportedProviderTranscript(
  request: ImportNativeTranscriptRequest,
  overrides?: Partial<NativeSessionSources>,
  after?: NativePosition,
): Promise<ImportedProviderTranscript> {
  if (!isSafeNativeSessionId(request.nativeSessionId)) {
    throw new Error('Invalid native session ID.');
  }
  const sources = resolveSources(overrides);
  if (request.provider === 'claude') {
    return importClaudeTranscript(sources.claudeProjectsDir, request.nativeSessionId, after);
  }
  if (request.provider === 'codex') {
    return importCodexTranscript(sources.codexSessionsDir, request.nativeSessionId, after);
  }
  return importOpenCodeTranscript(sources.opencodeDbPath, request.nativeSessionId);
}

export async function writeImportedProviderTranscriptFile(
  transcript: ImportedProviderTranscript,
): Promise<{ path: string; alreadyExisted: boolean }> {
  const dir = providerSessionsDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const filePath = join(dir, `${transcript.appSessionId}.jsonl`);
  const tempPath = join(dir, `.${transcript.appSessionId}.${randomUUID()}.tmp`);
  try {
    const position = transcript.position ? [JSON.stringify(transcript.position)] : [];
    await writeFile(tempPath, `${[...transcript.lines, ...position].join('\n')}\n`, {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx',
    });
    const modified = new Date(transcript.updatedAt);
    try {
      await utimes(tempPath, modified, modified);
    } catch {
      // Non-fatal if the filesystem rejects mtime preservation.
    }
    try {
      await link(tempPath, filePath);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'EEXIST'
      ) {
        return { path: filePath, alreadyExisted: true };
      }
      throw error;
    }
    return { path: filePath, alreadyExisted: false };
  } finally {
    await unlink(tempPath).catch(() => undefined);
  }
}

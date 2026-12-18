import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { link, mkdir, open, readdir, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  NATIVE_IMPORT_PROVIDERS,
  type DroidProfile,
  type NativeImportProvider,
  type NativeSessionCandidate,
} from '@droidex/protocol';
import { nonEmptyEnv, providerSessionsDir } from './droidexPaths.js';
import { altSessionRoots } from './droidProfiles.js';
import { errMsg } from './errors.js';
import { canonicalPath } from './filesystemPaths.js';
import { PERMISSION_SEMANTICS_REVISION } from './permissionSemantics.js';
import { PROJECT_THREAD_BRIEF_PREFIX } from './projects/projectThreadBrief.js';
import { codexHome } from './providers/codex/codexHarnessProcesses.js';
import { readSessionFileHead } from './sessionFileHead.js';
import type { StoredMessageLine } from './sessionTranscriptParser.js';
import { openCodeDataRoots } from './usage/OpenCodeIngest.js';
import { dateMs, firstNonEmpty, numberValue, objectValue, stringValue } from './values.js';

const DEFAULT_LIST_LIMIT = 60;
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

const CODEX_BOILERPLATE_PREFIXES = [
  '# AGENTS.md instructions',
  '<environment_context>',
  '<permissions instructions>',
  '<INSTRUCTIONS>',
  '<skills_instructions>',
  '<multi_agent_role>',
  '<multi_agent_mode>',
];

export interface NativeSessionSources {
  claudeProjectsDir: string;
  codexSessionsDir: string;
  opencodeDbPath: string;
  droidMainSessionsDir: string;
  droidAltRoots: readonly { profile: DroidProfile; root: string }[];
}

export type NativeSessionLookup = (candidate: {
  provider: NativeImportProvider;
  nativeSessionId: string;
  droidProfile?: DroidProfile;
}) => string | undefined;

export interface ListNativeSessionsOptions {
  provider?: NativeImportProvider;
  cwd?: string;
  query?: string;
  limit?: number;
  findExistingAppSessionId?: NativeSessionLookup;
}

export interface ImportNativeTranscriptRequest {
  provider: Exclude<NativeImportProvider, 'droid'>;
  nativeSessionId: string;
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

export function isSafeNativeSessionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('..') &&
    !value.includes('\0')
  );
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

// Keep a rolling window of the newest messages bounded by both count and
// serialized byte size so huge native transcripts never exhaust memory.
class BoundedTranscriptBuffer {
  private entries: { json: string; bytes: number; isUser: boolean }[] = [];
  private head = 0;
  private totalBytes = 0;
  private userCount = 0;

  constructor(
    private readonly maxMessages = MAX_IMPORTED_MESSAGES,
    private readonly maxBytes = MAX_IMPORTED_BYTES,
  ) {}

  push(line: StoredMessageLine): void {
    const json = JSON.stringify(line);
    const bytes = Buffer.byteLength(json, 'utf8') + 1;
    const isUser = line.message?.role === 'user';
    this.entries.push({ json, bytes, isUser });
    this.totalBytes += bytes;
    if (isUser) this.userCount += 1;

    while (
      this.entries.length - this.head > this.maxMessages ||
      (this.totalBytes > this.maxBytes && this.entries.length - this.head > 1)
    ) {
      const dropped = this.entries[this.head];
      this.head += 1;
      this.totalBytes -= dropped.bytes;
      if (dropped.isUser) this.userCount -= 1;
    }

    if (this.head >= 512 && this.head * 2 >= this.entries.length) {
      this.entries = this.entries.slice(this.head);
      this.head = 0;
    }
  }

  hasUser(): boolean {
    return this.userCount > 0;
  }

  toJsonLines(): string[] {
    return this.entries.slice(this.head).map((entry) => entry.json);
  }
}

async function forEachJsonlLine(filePath: string, onLine: (line: string) => void): Promise<void> {
  const stream = createReadStream(filePath, { highWaterMark: 64 * 1024 });
  let lineParts: Buffer[] = [];
  let lineBytes = 0;
  let skippingOversizedLine = false;

  const flushLine = () => {
    if (!skippingOversizedLine && lineBytes > 0) {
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
      }
    }
    flushLine();
  } finally {
    stream.destroy();
  }
}

function compactWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function deriveTitle(text: string, fallback: string): string {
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

function matchesFilter(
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
  return (
    text.length > 0 && !text.startsWith('<local-command') && !text.startsWith('<command-name>')
  );
}

function extractClaudeUserText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    const block = objectValue(item);
    if (block?.type === 'text') {
      const text = stringValue(block.text);
      if (text) parts.push(text);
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
  const results: ScannedFile[] = [];
  let projectDirs;
  try {
    projectDirs = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const dirEntry of projectDirs) {
    if (!dirEntry.isDirectory()) continue;
    const projectPath = join(projectsDir, dirEntry.name);
    let files;
    try {
      files = await readdir(projectPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const fileEntry of files) {
      if (!fileEntry.isFile() || !fileEntry.name.endsWith('.jsonl')) continue;
      if (fileEntry.name.startsWith('agent-')) continue;
      const filePath = join(projectPath, fileEntry.name);
      try {
        const st = await stat(filePath);
        if (st.size < MIN_SESSION_FILE_BYTES) continue;
        results.push({
          path: filePath,
          id: fileEntry.name.slice(0, -'.jsonl'.length),
          mtimeMs: st.mtimeMs,
          size: st.size,
        });
      } catch {
        continue;
      }
    }
  }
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
    ...(text && isClaudeUserPromptText(text) ? { text } : {}),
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
  if (record.isSidechain === true || record.isMeta === true) return;

  const message = objectValue(record.message);
  if (!message) return;
  if (type === 'user') {
    if (!fromTail && !acc.firstUserText) {
      const text = extractClaudeUserText(message.content);
      if (isClaudeUserPromptText(text)) acc.firstUserText = text;
    } else if (fromTail && !acc.tailUserText) {
      const text = extractClaudeUserText(message.content);
      if (isClaudeUserPromptText(text)) acc.tailUserText = text;
    }
  } else if (type === 'assistant') {
    acc.modelId = isUsableClaudeModel(stringValue(message.model)) ?? acc.modelId;
  }
}

async function summarizeClaudeSessionFile(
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

  // Always list the filename ID so locateClaudeSessionFile and dedupe match the file on disk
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
  const out: NativeSessionCandidate[] = [];
  let inspected = 0;
  for (const file of files) {
    if (out.length >= limit || inspected >= scanCap) break;
    inspected += 1;
    const candidate = await summarizeClaudeSessionFile(file);
    if (candidate && matchesFilter(candidate, canonicalCwd, queryLower)) out.push(candidate);
  }
  return out;
}

function locateClaudeSessionFile(projectsDir: string, nativeSessionId: string): string | null {
  if (!existsSync(projectsDir)) return null;
  const targetName = `${nativeSessionId}.jsonl`;
  let projectDirs;
  try {
    projectDirs = readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const dirEntry of projectDirs) {
    if (!dirEntry.isDirectory()) continue;
    const candidatePath = join(projectsDir, dirEntry.name, targetName);
    if (existsSync(candidatePath)) return candidatePath;
  }
  return null;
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

function convertClaudeUserBlocks(content: unknown): {
  blocks: Record<string, unknown>[];
  firstPromptText?: string;
} {
  const blocks: Record<string, unknown>[] = [];
  let firstPromptText: string | undefined;
  if (typeof content === 'string') {
    const trimmed = content.trim();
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
      const text = stringValue(block.text)?.trim();
      if (text) {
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

async function importClaudeTranscript(
  projectsDir: string,
  nativeSessionId: string,
): Promise<ImportedProviderTranscript> {
  const filePath = locateClaudeSessionFile(projectsDir, nativeSessionId);
  if (!filePath) throw new Error(`Claude Code session "${nativeSessionId}" was not found on disk.`);
  const st = await stat(filePath);

  let cwd = '';
  let customTitle: string | undefined;
  let summaryTitle: string | undefined;
  let firstUserText: string | undefined;
  let modelId: string | undefined;
  let latestTs = Math.round(st.mtimeMs);
  const messages = new BoundedTranscriptBuffer();

  let messageSeq = 0;
  await forEachJsonlLine(filePath, (line) => {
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
    if (record.isSidechain === true || record.isMeta === true) return;
    if (type !== 'user' && type !== 'assistant') return;

    const message = objectValue(record.message);
    if (!message) return;
    const ts = recordTimestampMs(record.timestamp, latestTs);
    if (ts > latestTs) latestTs = ts;
    const timestamp = new Date(ts).toISOString();
    const id = stringValue(record.uuid) ?? `import-${String(messageSeq)}`;
    messageSeq += 1;

    if (type === 'user') {
      const converted = convertClaudeUserBlocks(message.content);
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

    modelId = isUsableClaudeModel(stringValue(message.model)) ?? modelId;
    const blocks = convertClaudeAssistantBlocks(message.content);
    if (blocks.length > 0) {
      messages.push({
        type: 'message',
        id,
        timestamp,
        message: { role: 'assistant', content: blocks },
      });
    }
  });

  if (!messages.hasUser()) {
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
    ...(modelId ? { modelId } : {}),
    updatedAt: latestTs,
    messageLines: messages.toJsonLines(),
  });
}

// ── Codex ────────────────────────────────────────────────────────────

function isCodexBoilerplate(text: string): boolean {
  const trimmed = text.trimStart();
  return CODEX_BOILERPLATE_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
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
      const text = extractTextFromCodexContent(item?.content);
      return text && !isCodexBoilerplate(text) ? text : undefined;
    }
    return undefined;
  }
  if (
    type === 'response_item' &&
    stringValue(payload.type) === 'message' &&
    stringValue(payload.role) === 'user'
  ) {
    const text = extractTextFromCodexContent(payload.content);
    return text && !isCodexBoilerplate(text) ? text : undefined;
  }
  return undefined;
}

// Walks ~/.codex/sessions/YYYY/MM/DD in descending chronological order so listing
// recent sessions never touches older date folders.
async function collectCodexFiles(
  sessionsDir: string,
  maxFiles: number,
): Promise<ScannedCodexFile[]> {
  if (!existsSync(sessionsDir)) return [];
  const results: ScannedCodexFile[] = [];

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4 || results.length >= maxFiles) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        try {
          const st = await stat(entryPath);
          if (st.size < MIN_SESSION_FILE_BYTES) continue;
          results.push({ path: entryPath, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          continue;
        }
      }
    }
  };

  await walk(sessionsDir, 0);
  results.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return results;
}

async function summarizeCodexSessionFile(
  file: ScannedCodexFile,
): Promise<NativeSessionCandidate | null> {
  let headLines: string[];
  try {
    ({ headLines } = await readHeadAndTailLines(file.path, file.size, CODEX_HEAD_BYTES));
  } catch {
    return null;
  }

  let threadId: string | undefined;
  let cwd = '';
  let modelId: string | undefined;
  let firstUserText: string | undefined;

  for (const line of headLines) {
    const record = parseJsonLine(line);
    const type = stringValue(record?.type);
    const payload = objectValue(record?.payload);
    if (!type || !payload) continue;

    if (type === 'session_meta') {
      threadId = stringValue(payload.id) ?? threadId;
      cwd = stringValue(payload.cwd) ?? cwd;
    } else if (type === 'turn_context') {
      modelId = stringValue(payload.model) ?? modelId;
    } else {
      firstUserText ??= extractCodexFirstUserText(type, payload);
    }
  }

  if (!threadId || !firstUserText) return null;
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
  const files = await collectCodexFiles(sessionsDir, scanCap);
  const out: NativeSessionCandidate[] = [];
  for (const file of files) {
    if (out.length >= limit) break;
    const candidate = await summarizeCodexSessionFile(file);
    if (candidate && matchesFilter(candidate, canonicalCwd, queryLower)) out.push(candidate);
  }
  return out;
}

function locateCodexSessionFile(sessionsDir: string, threadId: string): string | null {
  if (!existsSync(sessionsDir)) return null;
  const suffix = `-${threadId}.jsonl`;
  const exact = `${threadId}.jsonl`;
  let found: string | null = null;

  const walk = (dir: string, depth: number): void => {
    if (depth > 4 || found) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      if (found) break;
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(entryPath, depth + 1);
      } else if (entry.isFile() && (entry.name.endsWith(suffix) || entry.name === exact)) {
        found = entryPath;
        return;
      }
    }
  };
  walk(sessionsDir, 0);
  return found;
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
    if (itemType === 'UserMessage' && text && !isCodexBoilerplate(text)) {
      return {
        target: 'item',
        line: codexMessageLine(itemId, timestamp, 'user', text),
        userText: text,
      };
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

function parseCodexResponseMessage(
  payload: Record<string, unknown>,
  timestamp: string,
  seq: number,
): { line: StoredMessageLine; userText?: string } | null {
  if (stringValue(payload.type) !== 'message') return null;
  const role = stringValue(payload.role);
  if (role !== 'user' && role !== 'assistant') return null;
  const text = extractTextFromCodexContent(payload.content);
  if (!text) return null;
  if (role === 'user' && isCodexBoilerplate(text)) return null;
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
): Promise<ImportedProviderTranscript> {
  const filePath = locateCodexSessionFile(sessionsDir, threadId);
  if (!filePath) throw new Error(`Codex session "${threadId}" was not found on disk.`);
  const st = await stat(filePath);

  let resolvedThreadId = threadId;
  let cwd = '';
  let modelId: string | undefined;
  let latestTs = Math.round(st.mtimeMs);
  const itemCompletedMessages = new BoundedTranscriptBuffer();
  const legacyEventMessages = new BoundedTranscriptBuffer();
  const responseMessages = new BoundedTranscriptBuffer();
  let itemSeq = 0;
  let legacySeq = 0;
  let responseSeq = 0;
  let firstUserText: string | undefined;

  await forEachJsonlLine(filePath, (line) => {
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
      modelId = stringValue(payload.model) ?? modelId;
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
      if (parsed) {
        responseSeq += 1;
        firstUserText ??= parsed.userText;
        responseMessages.push(parsed.line);
      }
    }
  });

  const messages = pickCodexMessageStream(
    responseMessages,
    itemCompletedMessages,
    legacyEventMessages,
  );
  if (!messages.hasUser()) {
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
    ...(modelId ? { modelId } : {}),
    updatedAt: latestTs,
    messageLines: messages.toJsonLines(),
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
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 1000');
    const rows = db
      .prepare(
        `
        SELECT s.id, s.title, s.directory, s.time_updated,
               (SELECT p.data
                FROM part p
                JOIN message m ON m.id = p.message_id
                WHERE p.session_id = s.id
                  AND json_valid(m.data)
                  AND json_extract(m.data, '$.role') = 'user'
                  AND json_valid(p.data)
                  AND json_extract(p.data, '$.type') = 'text'
                  AND trim(coalesce(json_extract(p.data, '$.text'), '')) != ''
                ORDER BY p.time_created ASC
                LIMIT 1) AS first_user_part,
               (SELECT m.data
                FROM message m
                WHERE m.session_id = s.id
                  AND json_valid(m.data)
                  AND json_extract(m.data, '$.role') = 'assistant'
                ORDER BY m.time_created DESC
                LIMIT 1) AS last_assistant_msg
        FROM session s
        WHERE s.parent_id IS NULL
          AND s.id IS NOT NULL
          AND s.time_updated IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM part p
            JOIN message m ON m.id = p.message_id
            WHERE p.session_id = s.id
              AND json_valid(m.data)
              AND json_extract(m.data, '$.role') = 'user'
              AND json_valid(p.data)
              AND json_extract(p.data, '$.type') = 'text'
              AND trim(coalesce(json_extract(p.data, '$.text'), '')) != ''
          )
        ORDER BY s.time_updated DESC
        LIMIT ?
      `,
      )
      .all(sqlLimit) as Record<string, unknown>[];

    const out: NativeSessionCandidate[] = [];
    for (const row of rows) {
      if (out.length >= limit) break;
      const id = stringValue(row.id);
      const updatedAt = numberValue(row.time_updated);
      if (!id || updatedAt === undefined) continue;
      const cwd = stringValue(row.directory) ?? '';
      const rawTitle = stringValue(row.title) ?? '';
      const userPart =
        typeof row.first_user_part === 'string' ? parseJsonLine(row.first_user_part) : null;
      const firstUserText = stringValue(userPart?.text)?.trim() ?? '';
      const assistantData =
        typeof row.last_assistant_msg === 'string' ? parseJsonLine(row.last_assistant_msg) : null;
      const modelId = assistantData ? openCodeModelIdFromMessage(assistantData) : undefined;
      const title = resolveOpenCodeTitle(rawTitle, firstUserText, id);
      const preview = firstUserText ? derivePreview(firstUserText) : undefined;

      const candidate: NativeSessionCandidate = {
        provider: 'opencode',
        nativeSessionId: id,
        title,
        cwd,
        updatedAt,
        ...(preview && preview !== title ? { preview } : {}),
        ...(modelId ? { modelId } : {}),
      };
      if (matchesFilter(candidate, canonicalCwd, queryLower)) out.push(candidate);
    }
    return out;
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

function queryOpenCodeFirstUserText(db: DatabaseSync, nativeSessionId: string): string | undefined {
  const row = db
    .prepare(
      `SELECT p.data AS data
       FROM part p
       JOIN message m ON m.id = p.message_id
       WHERE p.session_id = ?
         AND json_valid(m.data)
         AND json_extract(m.data, '$.role') = 'user'
         AND json_valid(p.data)
         AND json_extract(p.data, '$.type') = 'text'
         AND trim(coalesce(json_extract(p.data, '$.text'), '')) != ''
       ORDER BY p.time_created ASC
       LIMIT 1`,
    )
    .get(nativeSessionId) as { data?: unknown } | undefined;
  const parsed = typeof row?.data === 'string' ? parseJsonLine(row.data) : null;
  const text = stringValue(parsed?.text)?.trim();
  return text && text.length > 0 ? text : undefined;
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

async function importOpenCodeTranscript(
  dbPath: string,
  nativeSessionId: string,
): Promise<ImportedProviderTranscript> {
  if (!existsSync(dbPath)) {
    throw new Error('OpenCode session database was not found on this machine.');
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 1000');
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
    let firstUserText =
      !rawTitle || rawTitle.startsWith('New session - ')
        ? queryOpenCodeFirstUserText(db, nativeSessionId)
        : undefined;
    const msgRows = queryNewestOpenCodeMessages(db, nativeSessionId, MAX_IMPORTED_MESSAGES);

    let modelId: string | undefined;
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
            .filter((p) => stringValue(p.data.type) === 'text')
            .map((p) => stringValue(p.data.text)?.trim() ?? '')
            .filter(Boolean)
            .join('\n\n');
          if (text) {
            firstUserText ??= text;
            messages.push(codexMessageLine(msgId, timestamp, 'user', text));
          }
          continue;
        }

        modelId = openCodeModelIdFromMessage(data) ?? modelId;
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

      if (offset + OPENCODE_PART_BATCH_SIZE < msgRows.length) {
        await yieldToEventLoop();
      }
    }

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
      ...(modelId ? { modelId } : {}),
      updatedAt: latestTs,
      messageLines: messages.toJsonLines(),
    });
  } finally {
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
  const seen = new Set<string>();
  const results: ScannedDroidFile[] = [];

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
    for (const entry of entries) {
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        const nextPriority = preferredSlug && entry.name === preferredSlug ? 0 : priority;
        await walk(entryPath, depth + 1, droidProfile, nextPriority);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const id = entry.name.slice(0, -'.jsonl'.length);
        if (droidProfile && seen.has(id)) continue;
        try {
          const st = await stat(entryPath);
          if (st.size < MIN_SESSION_FILE_BYTES) continue;
          seen.add(id);
          results.push({
            path: entryPath,
            id,
            mtimeMs: st.mtimeMs,
            size: st.size,
            ...(droidProfile ? { droidProfile } : {}),
            priority,
          });
        } catch {
          continue;
        }
      }
    }
  };

  for (const { root, droidProfile } of roots) {
    if (existsSync(root)) await walk(root, 0, droidProfile, 1);
  }
  results.sort((a, b) => a.priority - b.priority || b.mtimeMs - a.mtimeMs);
  return results;
}

function summarizeDroidSessionFile(file: ScannedDroidFile): NativeSessionCandidate | null {
  let head;
  try {
    head = readSessionFileHead(file.path, file.size);
  } catch {
    return null;
  }
  const start = head.start;
  if (!start || !head.hasCompletedConversation || head.isProjectThread) return null;
  if (start.callingSessionId) return null;
  if (start.decompSessionType === 'worker' || start.decompSessionType === 'validator') return null;
  if (start.provider && start.provider !== 'droid') return null;

  const title = firstNonEmpty(start.sessionTitle, start.title) ?? `Droid ${file.id.slice(0, 8)}`;
  return {
    provider: 'droid',
    nativeSessionId: file.id,
    title,
    cwd: start.cwd ?? '',
    updatedAt: Math.round(file.mtimeMs),
    ...(file.droidProfile ? { droidProfile: file.droidProfile } : {}),
  };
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
  const out: NativeSessionCandidate[] = [];
  let inspected = 0;

  for (const file of files) {
    if (out.length >= limit || inspected >= scanCap) break;
    // Once we passed priority-0 matching slug dirs for a cwd filter, stop if
    // we've already checked plenty of non-matching directories.
    if (preferredSlug && file.priority > 0 && inspected >= 80 && out.length > 0) break;
    inspected += 1;
    if (inspected % 16 === 0) await yieldToEventLoop();

    const candidate = summarizeDroidSessionFile(file);
    if (candidate && matchesFilter(candidate, canonicalCwd, queryLower)) out.push(candidate);
  }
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

  const findInDir = (dir: string, depth: number): string | null => {
    if (depth > 4) return null;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const entryPath = join(dir, entry.name);
      if (entry.isFile() && entry.name === targetName) return entryPath;
      if (entry.isDirectory()) {
        const nested = findInDir(entryPath, depth + 1);
        if (nested) return nested;
      }
    }
    return null;
  };

  for (const { root, droidProfile: profile } of roots) {
    if (!existsSync(root)) continue;
    const found = findInDir(root, 0);
    if (found) return { path: found, ...(profile ? { droidProfile: profile } : {}) };
  }
  return null;
}

// ── Public API ───────────────────────────────────────────────────────

function buildTranscriptPayload(input: {
  appSessionId: string;
  providerSessionId: string;
  provider: Exclude<NativeImportProvider, 'droid'>;
  resumeId?: string;
  cwd: string;
  title: string;
  modelId?: string;
  updatedAt: number;
  messageLines: string[];
}): ImportedProviderTranscript {
  const head = {
    type: 'session_start',
    id: input.appSessionId,
    provider: input.provider,
    cwd: input.cwd,
    title: input.title,
    autonomyLevel: 'low',
    interactionMode: 'auto',
    permissionSemanticsRevision: PERMISSION_SEMANTICS_REVISION,
    ...(input.resumeId ? { resumeId: input.resumeId } : {}),
    ...(input.provider === 'codex' ? { canvasTools: 'none' } : {}),
    ...(input.modelId ? { modelId: input.modelId } : {}),
  };
  return {
    appSessionId: input.appSessionId,
    providerSessionId: input.providerSessionId,
    provider: input.provider,
    ...(input.resumeId ? { resumeId: input.resumeId } : {}),
    cwd: input.cwd,
    title: input.title,
    ...(input.modelId ? { modelId: input.modelId } : {}),
    updatedAt: input.updatedAt,
    lines: [JSON.stringify(head), ...input.messageLines],
  };
}

export async function listNativeSessions(
  options: ListNativeSessionsOptions = {},
  overrides?: Partial<NativeSessionSources>,
): Promise<NativeSessionCandidate[]> {
  const sources = resolveSources(overrides);
  const limit = options.limit ?? DEFAULT_LIST_LIMIT;
  const canonicalCwd = options.cwd ? canonicalPath(options.cwd) : null;
  const queryLower = (options.query ?? '').trim().toLowerCase();
  const hasFilter = canonicalCwd !== null || queryLower.length > 0;
  const scanCap = hasFilter ? FILTERED_SCAN_CAP_PER_PROVIDER : DEFAULT_SCAN_CAP_PER_PROVIDER;
  const providers: NativeImportProvider[] = options.provider
    ? [options.provider]
    : [...NATIVE_IMPORT_PROVIDERS];

  const all: NativeSessionCandidate[] = [];
  for (const provider of providers) {
    if (provider === 'claude') {
      all.push(
        ...(await listClaudeNativeSessions(
          sources.claudeProjectsDir,
          scanCap,
          limit,
          canonicalCwd,
          queryLower,
        )),
      );
    } else if (provider === 'codex') {
      all.push(
        ...(await listCodexNativeSessions(
          sources.codexSessionsDir,
          scanCap,
          limit,
          canonicalCwd,
          queryLower,
        )),
      );
    } else if (provider === 'opencode') {
      await yieldToEventLoop();
      try {
        all.push(
          ...listOpenCodeNativeSessions(
            sources.opencodeDbPath,
            scanCap,
            limit,
            canonicalCwd,
            queryLower,
          ),
        );
      } catch (error) {
        if (options.provider === 'opencode') throw error;
        console.warn(`OpenCode native session scan failed: ${errMsg(error)}`);
      }
      await yieldToEventLoop();
    } else {
      all.push(
        ...(await listDroidNativeSessions(sources, scanCap, limit, canonicalCwd, queryLower)),
      );
    }
  }

  all.sort((a, b) => b.updatedAt - a.updatedAt);
  const sliced = all.slice(0, limit);
  if (!options.findExistingAppSessionId) return sliced;

  return sliced.map((candidate) => {
    const existingAppSessionId = options.findExistingAppSessionId?.({
      provider: candidate.provider,
      nativeSessionId: candidate.nativeSessionId,
      ...(candidate.droidProfile ? { droidProfile: candidate.droidProfile } : {}),
    });
    return existingAppSessionId ? { ...candidate, existingAppSessionId } : candidate;
  });
}

export async function buildImportedProviderTranscript(
  request: ImportNativeTranscriptRequest,
  overrides?: Partial<NativeSessionSources>,
): Promise<ImportedProviderTranscript> {
  if (!isSafeNativeSessionId(request.nativeSessionId)) {
    throw new Error('Invalid native session ID.');
  }
  const sources = resolveSources(overrides);
  if (request.provider === 'claude') {
    return importClaudeTranscript(sources.claudeProjectsDir, request.nativeSessionId);
  }
  if (request.provider === 'codex') {
    return importCodexTranscript(sources.codexSessionsDir, request.nativeSessionId);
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
    await writeFile(tempPath, `${transcript.lines.join('\n')}\n`, {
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

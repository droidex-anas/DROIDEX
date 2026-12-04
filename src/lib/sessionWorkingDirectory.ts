import type { TranscriptEvent } from '@droidex/protocol';
import type { GitWorktree } from '../types/vcs';
import { chunkedSequenceChunks } from './chunkedSequence';
import { extractFileChange } from './diff';
import { comparablePath, normalizePath } from './pathComparison';

const DIRECT_DIRECTORY_KEYS = new Set(['cwd', 'workdir', 'workingDirectory']);
const PATH_EVIDENCE_KEYS = new Set([
  'cmd',
  'command',
  'path',
  'file',
  'filePath',
  'file_path',
  'target_file',
]);

interface PreparedWorktree {
  path: string;
  comparable: string;
}

interface PreparedWorktrees {
  key: string;
  paths: PreparedWorktree[];
}

interface ScanState {
  endIndex: number;
  workingDirectory: string;
  latestToolCwd: string;
}

const PREPARED_WORKTREE_CACHE_LIMIT = 64;
const preparedWorktrees = new Map<string, PreparedWorktrees>();
const scanResults = new WeakMap<readonly TranscriptEvent[], Map<string, string>>();
const chunkScanStates = new WeakMap<readonly unknown[], Map<string, ScanState>>();

function prepareRegisteredWorktrees(
  registeredWorktrees: readonly GitWorktree[],
): PreparedWorktrees {
  const key = JSON.stringify(registeredWorktrees.map((worktree) => [worktree.path, worktree.bare]));
  const cached = preparedWorktrees.get(key);
  if (cached) {
    preparedWorktrees.delete(key);
    preparedWorktrees.set(key, cached);
    return cached;
  }
  const paths = registeredWorktrees.flatMap((worktree) =>
    worktree.bare || !worktree.path
      ? []
      : [{ path: worktree.path, comparable: comparablePath(worktree.path) }],
  );
  paths.sort((left, right) => right.comparable.length - left.comparable.length);
  const prepared = { key, paths };
  preparedWorktrees.set(key, prepared);
  if (preparedWorktrees.size > PREPARED_WORKTREE_CACHE_LIMIT) {
    const oldest = preparedWorktrees.keys().next().value;
    if (oldest !== undefined) preparedWorktrees.delete(oldest);
  }
  return prepared;
}

function pathContains(comparableRoot: string, candidate: string): boolean {
  const normalizedCandidate = comparablePath(candidate);
  return (
    normalizedCandidate === comparableRoot || normalizedCandidate.startsWith(`${comparableRoot}/`)
  );
}

function isAbsolutePath(path: string): boolean {
  const normalized = normalizePath(path);
  return normalized.startsWith('/') || /^[a-z]:\//i.test(normalized);
}

function resolveToolPath(path: string, cwd: string): string {
  if (isAbsolutePath(path)) return path;
  return `${normalizePath(cwd)}/${path.replace(/^\.\//, '')}`;
}

function isPathReferenceBoundary(character: string | undefined): boolean {
  return character === undefined || /[\s"'`=,:;()[\]{}|&]/.test(character);
}

function stringsForKeys(value: unknown, keys: Set<string>, output: string[] = []): string[] {
  if (!value || typeof value !== 'object') return output;
  if (Array.isArray(value)) {
    for (const item of value) stringsForKeys(item, keys, output);
    return output;
  }
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' && keys.has(key)) output.push(item);
    else if (item && typeof item === 'object') stringsForKeys(item, keys, output);
  }
  return output;
}

function referencedWorktree(
  evidence: string,
  worktrees: readonly PreparedWorktree[],
): PreparedWorktree | undefined {
  const normalizedEvidence = comparablePath(evidence);
  return worktrees.find((worktree) => {
    const normalizedWorktree = worktree.comparable;
    let index = normalizedEvidence.indexOf(normalizedWorktree);
    while (index >= 0) {
      const before = normalizedEvidence[index - 1];
      const after = normalizedEvidence[index + normalizedWorktree.length];
      if (isPathReferenceBoundary(before) && (after === '/' || isPathReferenceBoundary(after))) {
        return true;
      }
      index = normalizedEvidence.indexOf(normalizedWorktree, index + normalizedWorktree.length);
    }
    return false;
  });
}

function scanToolEvent(
  event: TranscriptEvent,
  worktrees: readonly PreparedWorktree[],
  scan: { workingDirectory: string; latestToolCwd: string },
): void {
  for (const directory of stringsForKeys(event.toolArgs, DIRECT_DIRECTORY_KEYS)) {
    scan.latestToolCwd = directory;
    const match = worktrees.find((worktree) => pathContains(worktree.comparable, directory));
    if (match) scan.workingDirectory = match.path;
  }

  const change = extractFileChange(event.toolName, event.toolArgs);
  if (change) {
    const resolvedPath = resolveToolPath(change.path, scan.latestToolCwd);
    const match = worktrees.find((worktree) => pathContains(worktree.comparable, resolvedPath));
    if (match) scan.workingDirectory = match.path;
  }

  for (const evidence of stringsForKeys(event.toolArgs, PATH_EVIDENCE_KEYS)) {
    const match = referencedWorktree(evidence, worktrees);
    if (match) scan.workingDirectory = match.path;
  }
}

function scanCacheKey(
  scope: string,
  sourceSessionId: string | undefined,
  sessionCwd: string,
  worktreeKey: string,
): string {
  return JSON.stringify([scope, sourceSessionId ?? null, sessionCwd, worktreeKey]);
}

function cachedScanResult(transcript: readonly TranscriptEvent[], key: string): string | undefined {
  return scanResults.get(transcript)?.get(key);
}

function rememberScanResult(
  transcript: readonly TranscriptEvent[],
  key: string,
  result: string,
): void {
  let results = scanResults.get(transcript);
  if (!results) {
    results = new Map();
    scanResults.set(transcript, results);
  }
  if (!results.has(key)) results.clear();
  results.set(key, result);
}

function rememberChunkScanState(chunk: readonly unknown[], key: string, state: ScanState): void {
  let states = chunkScanStates.get(chunk);
  if (!states) {
    states = new Map();
    chunkScanStates.set(chunk, states);
  }
  if (!states.has(key)) states.clear();
  states.set(key, state);
}

function scanIncludes(
  scope: 'all' | 'source',
  sourceSessionId: string | undefined,
): (event: TranscriptEvent) => boolean {
  if (scope === 'all') return () => true;
  if (sourceSessionId) return (event) => event.sourceSessionId === sourceSessionId;
  return (event) => event.role === 'primary';
}

function reusableScanStart(
  chunks: readonly (readonly TranscriptEvent[])[],
  settledChunkCount: number,
  key: string,
  scan: { workingDirectory: string; latestToolCwd: string },
): { startChunk: number; startIndex: number } {
  let startChunk = 0;
  let startIndex = 0;
  let position = 0;
  for (let index = 0; index < settledChunkCount; index += 1) {
    const chunk = chunks[index];
    position += chunk.length;
    const cached = chunkScanStates.get(chunk)?.get(key);
    if (cached?.endIndex !== position) break;
    scan.workingDirectory = cached.workingDirectory;
    scan.latestToolCwd = cached.latestToolCwd;
    startChunk = index + 1;
    startIndex = position;
  }
  return { startChunk, startIndex };
}

function scanWorkingDirectory(
  sessionCwd: string,
  transcript: readonly TranscriptEvent[],
  registeredWorktrees: readonly GitWorktree[],
  scope: 'all' | 'source',
  sourceSessionId: string | undefined,
): string {
  const prepared = prepareRegisteredWorktrees(registeredWorktrees);
  if (prepared.paths.length === 0) return sessionCwd;
  const key = scanCacheKey(scope, sourceSessionId, sessionCwd, prepared.key);
  const exact = cachedScanResult(transcript, key);
  if (exact !== undefined) return exact;

  const includes = scanIncludes(scope, sourceSessionId);
  const scan = { workingDirectory: sessionCwd, latestToolCwd: sessionCwd };
  const chunks = chunkedSequenceChunks(transcript);
  const settledChunkCount = Math.max(0, chunks.length - 1);
  const { startChunk, startIndex } = reusableScanStart(chunks, settledChunkCount, key, scan);

  let eventIndex = startIndex;
  for (let chunkIndex = startChunk; chunkIndex < chunks.length; chunkIndex += 1) {
    const chunk = chunks[chunkIndex];
    for (const event of chunk) {
      eventIndex += 1;
      if (event.kind === 'tool_call' && includes(event)) scanToolEvent(event, prepared.paths, scan);
    }
    if (chunkIndex < settledChunkCount) {
      rememberChunkScanState(chunk, key, {
        endIndex: eventIndex,
        workingDirectory: scan.workingDirectory,
        latestToolCwd: scan.latestToolCwd,
      });
    }
  }

  rememberScanResult(transcript, key, scan.workingDirectory);
  return scan.workingDirectory;
}

export function sessionWorkingDirectory(
  sessionCwd: string,
  transcript: readonly TranscriptEvent[],
  registeredWorktrees: readonly GitWorktree[],
): string {
  return scanWorkingDirectory(sessionCwd, transcript, registeredWorktrees, 'all', undefined);
}

export function sessionWorkingDirectoryForSource(
  sessionCwd: string,
  transcript: readonly TranscriptEvent[],
  registeredWorktrees: readonly GitWorktree[],
  sourceSessionId?: string,
): string {
  return scanWorkingDirectory(
    sessionCwd,
    transcript,
    registeredWorktrees,
    'source',
    sourceSessionId,
  );
}

export function worktreeDiscoveryRevision(
  transcript: readonly TranscriptEvent[],
  sourceSessionId?: string,
): string {
  for (let index = transcript.length - 1; index >= 0; index--) {
    const event = transcript[index];
    if (event.kind !== 'tool_result') continue;
    if (sourceSessionId ? event.sourceSessionId === sourceSessionId : event.role === 'primary') {
      return event.id;
    }
  }
  return '';
}

export function workingDirectoryDuringDiscovery(
  sessionCwd: string,
  discoveryCwd: string,
  hasDiscoverySnapshot: boolean,
  registeredWorktrees: readonly GitWorktree[],
  inferredDirectory: string,
): string {
  const migratedTargetConfirmed = registeredWorktrees.some(
    (worktree) =>
      worktree.path !== null && comparablePath(worktree.path) === comparablePath(discoveryCwd),
  );
  return discoveryCwd !== sessionCwd && (!hasDiscoverySnapshot || !migratedTargetConfirmed)
    ? discoveryCwd
    : inferredDirectory;
}

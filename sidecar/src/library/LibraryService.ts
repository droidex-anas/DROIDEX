import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import {
  LIBRARY_HARNESSES,
  type ArtifactAuthorKind,
  type ArtifactChangeLink,
  type ArtifactContentResponse,
  type ArtifactDesignLink,
  type ArtifactKind,
  type ArtifactSortBy,
  type ArtifactProjectSummary,
  type ArtifactTagCount,
  type ArtifactUploads,
  type ArtifactRecord,
  type ArtifactVersionRecord,
  type LibraryAttachmentCheckResult,
  type LibraryAttachmentRef,
  type LibraryHarnessKey,
  type LibrarySnapshot,
  type LibraryUserProfile,
  type MemoryEntry,
  type MemoryHeaderPreview,
  type ProviderKind,
} from '@droidex/protocol';
import { MAX_LIBRARY_TEXT_BYTES } from '@droidex/protocol';
import { revisionSourceDirectory } from '../canvas/canvasFiles.js';
import { errMsg } from '../errors.js';
import { buildFtsQuery, LibraryDatabase, parseJson } from './libraryDatabase.js';
import { LibraryMemory, workspaceKeyOf } from './LibraryMemory.js';
import {
  hasSyncedObject,
  listArtifactSyncDigests,
  listMemorySyncDigests,
  readArtifactSyncBundles,
  readMemorySyncRows,
  readSyncedObject,
  upsertSyncedArtifacts,
  upsertSyncedMemories,
  writeSyncedObject,
  type ArtifactSyncBundle,
  type ArtifactSyncDigest,
  type MemorySyncDigest,
} from './librarySync.js';
import {
  buildPreviewText,
  inferArtifactKind,
  inferMimeAndExt,
  isTextReadableArtifact,
  LibraryObjectStore,
} from './libraryObjects.js';
import { buildMemoryHeader } from './memoryHeader.js';
import { MemoryLearning } from './memoryLearning.js';
import { MemoryTidy } from './memoryTidy.js';
import {
  discoverImportCandidates,
  extractMemoryItemsFromSource,
  scanMemoryImportSources,
} from './libraryImport.js';
import { runWorkspaceBackfill } from './libraryBackfill.js';
import {
  captureFile,
  capturedTitle,
  type SessionFiles,
  filesUnder,
  MAX_ARTIFACT_FILE_BYTES,
  type ArtifactOrigin,
} from './libraryCapture.js';
import {
  CASE_INSENSITIVE_PATHS,
  LibraryAuthorizationError,
  pathsMatch,
  realOrResolved,
  resolveAndReadAllowedArtifactPath,
  statFileIdentity,
  URL_SCHEME_PATTERN,
  type FileIdentity,
} from './librarySourcePath.js';

export { LibraryAuthorizationError };

const SNAPSHOT_ARTIFACT_LIMIT = 1000;
const SNAPSHOT_MEMORY_LIMIT = 1500;
const SNAPSHOT_PREVIEW_MAX_CHARS = 400;
const SNAPSHOT_QUOTE_MAX_CHARS = 400;
// Keep the whole LibrarySnapshot well below the 8 MiB bridge socket limit.
const SNAPSHOT_TOTAL_BUDGET_BYTES = 3 * 1024 * 1024;
const SNAPSHOT_ARTIFACT_BUDGET_BYTES = 1_500_000;
const SNAPSHOT_MEMORY_BUDGET_BYTES = 1_500_000;

function libraryOnlyHarnesses(
  chosen: Partial<Record<LibraryHarnessKey, unknown>>,
): Record<LibraryHarnessKey, boolean> {
  return Object.fromEntries(
    LIBRARY_HARNESSES.map((harness) => [harness, chosen[harness] === true]),
  ) as Record<LibraryHarnessKey, boolean>;
}

function takesHeader(provider: ProviderKind): provider is LibraryHarnessKey {
  return LIBRARY_HARNESSES.some((harness) => harness === provider);
}

interface SessionContextRecord {
  appSessionId: string;
  outputsDir: string;
  projectId?: string;
  workspaceKey?: string;
  createdAt: number;
}

export type BotArtifactDestination =
  | {
      kind: 'new';
      artifactId: string;
      commitmentId?: string;
      writeKey?: string;
      allowedSourceRoots?: readonly string[];
    }
  | {
      kind: 'version';
      artifactId: string;
      expectedVersion: number;
      commitmentId?: string;
      writeKey?: string;
      allowedSourceRoots?: readonly string[];
    };

export interface BotArtifactMutationAuth {
  artifactId: string;
  expectedVersion?: number;
  commitmentId?: string;
  writeKey?: string;
}

export interface BotWriteReceipt {
  artifact: ArtifactRecord;
  version: number;
  contentHash?: string;
}

export interface SaveArtifactInput {
  capturedAt?: number;
  id?: string;
  title: string;
  kind?: ArtifactKind;
  content?: string | Buffer;
  sourcePath?: string;
  mimeType?: string;
  ext?: string;
  authorKind?: ArtifactAuthorKind;
  appSessionId?: string;
  provider?: ProviderKind;
  modelId?: string;
  projectId?: string;
  projectTitle?: string;
  threadTitle?: string;
  tags?: string[];
  designLink?: ArtifactDesignLink;
  changeLink?: ArtifactChangeLink;
  note?: string;
  botDestination?: BotArtifactDestination;
}

// A file the user attached to a chat, indexed via denormalized column.
const UPLOAD_SQL = `a.is_upload = 1`;
// A file captured from a project's folder, indexed via denormalized column.
const PROJECT_FILE_SQL = `is_project_file = 1`;
// One nobody renamed, tagged or pinned since: a team's plan, handoffs and evidence.
const TEAM_FILE_SQL = `(tags_json = '["project"]' AND pinned = 0 AND EXISTS (
  SELECT 1 FROM library_meta WHERE value = title AND key IN (
    'capture:title:' || source_path,
    'capture:title:project:' || project_id || ':' || source_path)))`;
const PROJECT_SOURCE_PREFIX = 'capture:artifact:';
// A folded repeat's id points at the card it joined, so chat cards saved with it still open.
const FOLDED_PREFIX = 'folded:artifact:';
const BOT_WRITE_PREFIX = 'bot:write:';
const BOT_ARTIFACT_PREFIX = 'bot:artifact:';

interface RecordedBotWrite {
  artifactId: string;
  version: number;
  contentHash: string | null;
  fingerprint: string;
}

interface BotArtifactOwnership {
  createdAt: number;
  commitmentId?: string;
}

interface SourcePathPrecheck {
  resolvedRaw: string;
  canonicalSourcePath: string;
  conflictIds: Set<string>;
}

interface BotFingerprintOverride {
  expectedVersion: number | null;
  title: string | null;
}

interface DeleteArtifactRow {
  source_path: string | null;
  project_id: string | null;
  design_link_json: string | null;
  current_version: number;
  archived: number;
  author_kind: ArtifactAuthorKind;
}

function assertNonEmptyId(value: string, label: string): void {
  if (value.length === 0 || value.trim() !== value) {
    throw new LibraryAuthorizationError(
      'invalid-destination',
      `Bot Library ${label} must be a non-empty identifier without surrounding whitespace.`,
    );
  }
}

function readLocalArtifactFile(filePath: string): Buffer {
  const stat = statSync(filePath);
  if (!stat.isFile()) throw new Error('Artifact source path must be a regular file.');
  if (stat.size > MAX_ARTIFACT_FILE_BYTES) {
    throw new Error(
      `File exceeds the ${String(Math.round(MAX_ARTIFACT_FILE_BYTES / (1024 * 1024)))} MB Library artifact limit.`,
    );
  }
  return readFileSync(filePath);
}

function resolveBotSourceInput(
  rawSourcePath: string | undefined,
  allowedSourceRoots: readonly string[] | undefined,
  needsBytes: boolean,
): { sourcePath?: string; bytes: Buffer | null; fileIdentity?: FileIdentity } {
  if (!rawSourcePath) return { bytes: null };
  if (URL_SCHEME_PATTERN.test(rawSourcePath) || !isAbsolute(rawSourcePath)) {
    throw new LibraryAuthorizationError(
      'outside-root',
      'Access denied: Bot artifact source path must be an absolute local file path.',
    );
  }
  if (!allowedSourceRoots || allowedSourceRoots.length === 0) {
    throw new LibraryAuthorizationError(
      'outside-root',
      'Access denied: Bot artifact source path requires allowedSourceRoots. Pass content directly instead.',
    );
  }
  const validated = resolveAndReadAllowedArtifactPath(
    rawSourcePath,
    allowedSourceRoots,
    needsBytes,
  );
  return {
    sourcePath: validated.sourcePath,
    bytes: needsBytes && validated.bytes !== undefined ? validated.bytes : null,
    ...(validated.fileIdentity ? { fileIdentity: validated.fileIdentity } : {}),
  };
}

function assertPositiveVersion(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new LibraryAuthorizationError(
      'invalid-destination',
      `Bot Library ${label} must be a positive integer.`,
    );
  }
}

function validateBotDestination(
  destination: BotArtifactDestination,
  input: Pick<SaveArtifactInput, 'id' | 'projectId'>,
): void {
  assertNonEmptyId(destination.artifactId, 'artifactId');
  if (destination.commitmentId !== undefined) {
    assertNonEmptyId(destination.commitmentId, 'commitmentId');
  }
  if (destination.writeKey !== undefined) {
    assertNonEmptyId(destination.writeKey, 'writeKey');
  }
  if (destination.kind === 'version') {
    assertPositiveVersion(destination.expectedVersion, 'expectedVersion');
  }
  if (input.id !== undefined && input.id !== destination.artifactId) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library save: requested artifact "${input.id}" does not match authorized destination "${destination.artifactId}".`,
    );
  }
  if (input.projectId !== undefined) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      'Refused Bot Library save: Bot writes cannot target a Project Library scope.',
    );
  }
}

function assertBotOwnershipMatch(
  artifactId: string,
  authorKind: ArtifactAuthorKind,
  ownership: BotArtifactOwnership | undefined,
  commitmentId: string | undefined,
  verb: 'save' | 'update' | 'delete',
): void {
  if (authorKind === 'user' || !ownership) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library ${verb}: artifact "${artifactId}" is not owned by Bot.`,
    );
  }
  if (commitmentId !== undefined && ownership.commitmentId !== commitmentId) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library ${verb}: artifact "${artifactId}" belongs to a different commitment.`,
    );
  }
}

function assertNewBotDestinationFree(
  artifactId: string,
  rowById: ArtifactRow | undefined,
  rowByDesign: ArtifactRow | undefined,
  rowsBySourcePath: readonly ArtifactRow[],
): void {
  if (rowById) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library save: artifact "${artifactId}" already exists.`,
    );
  }
  if (rowByDesign) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library save: design link resolves to existing artifact "${rowByDesign.id}".`,
    );
  }
  const firstConflict = rowsBySourcePath.at(0);
  if (firstConflict) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library save: source path resolves to existing artifact "${firstConflict.id}". Pass content directly instead of path to save a separate Bot artifact.`,
    );
  }
}

function assertVersionBotDestinationOwned(
  destination: Extract<BotArtifactDestination, { kind: 'version' }>,
  rowById: ArtifactRow | undefined,
  ownership: BotArtifactOwnership | undefined,
  rowByDesign: ArtifactRow | undefined,
  rowsBySourcePath: readonly ArtifactRow[],
): ArtifactRow {
  if (!rowById) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library save: authorized artifact "${destination.artifactId}" does not exist.`,
    );
  }
  if (rowById.archived === 1) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library save: artifact "${destination.artifactId}" is archived.`,
    );
  }
  if (rowById.project_id !== null) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library save: artifact "${destination.artifactId}" belongs to a Project.`,
    );
  }
  assertBotOwnershipMatch(
    destination.artifactId,
    rowById.author_kind,
    ownership,
    destination.commitmentId,
    'save',
  );
  if (rowByDesign && rowByDesign.id !== destination.artifactId) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library save: design link resolves to foreign artifact "${rowByDesign.id}".`,
    );
  }
  const foreignSource = rowsBySourcePath.find((row) => row.id !== destination.artifactId);
  if (foreignSource) {
    throw new LibraryAuthorizationError(
      'foreign-destination',
      `Refused Bot Library save: source path resolves to foreign artifact "${foreignSource.id}". Pass content directly instead of path.`,
    );
  }
  if (
    rowById.current_version !== destination.expectedVersion ||
    rowById.version_count !== destination.expectedVersion
  ) {
    throw new LibraryAuthorizationError(
      'stale-version',
      `Refused Bot Library save: artifact "${destination.artifactId}" is at version ${String(rowById.current_version)}, expected ${String(destination.expectedVersion)}.`,
    );
  }
  return rowById;
}

function validateBotMutationAuth(auth: BotArtifactMutationAuth): void {
  assertNonEmptyId(auth.artifactId, 'artifactId');
  if (auth.commitmentId !== undefined) {
    assertNonEmptyId(auth.commitmentId, 'commitmentId');
  }
  if (auth.expectedVersion !== undefined) {
    assertPositiveVersion(auth.expectedVersion, 'expectedVersion');
  }
  if (auth.writeKey !== undefined) {
    assertNonEmptyId(auth.writeKey, 'writeKey');
  }
}

function projectVersionRow(row: ArtifactRow, versionRow: ArtifactVersionRow): ArtifactRow {
  if (row.current_version === versionRow.version) return row;
  return {
    ...row,
    current_version: versionRow.version,
    content_hash: versionRow.content_hash,
    size_bytes: versionRow.size_bytes,
    mime_type: versionRow.mime_type,
    ext: versionRow.ext ?? row.ext,
    preview_text: versionRow.preview_text,
    design_link_json: versionRow.design_link_json,
    change_link_json: versionRow.change_link_json,
  };
}

function sourcePathAliasesTarget(
  candidatePath: string,
  resolvedRaw: string,
  canonicalSourcePath: string,
  targetIdentity: FileIdentity | undefined,
): boolean {
  if (pathsMatch(candidatePath, resolvedRaw) || pathsMatch(candidatePath, canonicalSourcePath)) {
    return true;
  }
  if (targetIdentity) {
    const candidateIdentity = statFileIdentity(candidatePath);
    if (candidateIdentity) {
      return (
        candidateIdentity.dev === targetIdentity.dev && candidateIdentity.ino === targetIdentity.ino
      );
    }
  }
  return pathsMatch(realOrResolved(candidatePath), canonicalSourcePath);
}

function botWriteFingerprint(params: {
  destination: BotArtifactDestination;
  kind: ArtifactKind;
  title: string | null;
  expectedVersion: number | null;
  ext: string;
  mimeType: string;
  contentHash: string | null;
  sourcePath: string | undefined;
  tags: readonly string[] | undefined;
  note: string | undefined;
  designLink: ArtifactDesignLink | undefined;
  changeLink: ArtifactChangeLink | undefined;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        destinationKind: params.destination.kind,
        artifactId: params.destination.artifactId,
        expectedVersion: params.expectedVersion,
        kind: params.kind,
        title: params.title,
        ext: params.ext,
        mimeType: params.mimeType,
        contentHash: params.contentHash,
        sourcePath: params.sourcePath ?? null,
        tags: params.tags !== undefined ? normalizeTags(params.tags) : null,
        note: params.note?.trim() ?? null,
        designLink: params.designLink ?? null,
        changeLink: params.changeLink ?? null,
      }),
    )
    .digest('hex');
}

function botMetadataUpdateFingerprint(params: {
  artifactId: string;
  expectedVersion: number | null;
  title: string | undefined;
  tags: readonly string[] | undefined;
  pinned: boolean | undefined;
  archived: boolean | undefined;
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        op: 'metadata-update',
        artifactId: params.artifactId,
        expectedVersion: params.expectedVersion,
        title: params.title !== undefined ? params.title.trim().slice(0, 160) : null,
        tags: params.tags !== undefined ? normalizeTags(params.tags) : null,
        pinned: params.pinned ?? null,
        archived: params.archived ?? null,
      }),
    )
    .digest('hex');
}
const UNASSIGNED_PROJECT_FILTER = '__unassigned__';
// The most rows one search returns, as a project's page grows by "Show more".
const MAX_SEARCH_ROWS = 2000;
const FOLDER_MIME = 'inode/directory';

// A capture's state for one path, kept per owner so each Project deletes only its own card.
function captureFileKey(path: string, projectId?: string): string {
  return `capture:file:${projectId ? `project:${projectId}:` : ''}${path}`;
}

function projectDeletedPathFromKey(key: string): string | null {
  if (!key.startsWith('capture:file:project:')) return null;
  const rest = key.slice('capture:file:project:'.length);
  const sep = rest.indexOf(':');
  return sep >= 0 ? rest.slice(sep + 1) : null;
}

function artifactFlags(
  authorKind: ArtifactAuthorKind,
  tags: readonly string[],
): { isUpload: number; isProjectFile: number } {
  let isUpload = 0;
  let isProjectFile = 0;
  for (const tag of tags) {
    const lower = tag.toLowerCase();
    if (lower === 'attachment' && authorKind === 'user') isUpload = 1;
    if (lower === 'project') isProjectFile = 1;
  }
  return { isUpload, isProjectFile };
}

/** Fast conservative UTF-8 byte estimate that avoids per-row JSON.stringify during snapshot builds. */
function estimateArtifactBytes(record: ArtifactRecord): number {
  let chars =
    260 +
    record.id.length +
    record.title.length +
    record.mimeType.length +
    record.ext.length +
    record.previewText.length +
    (record.contentHash?.length ?? 0) +
    (record.sourcePath?.length ?? 0) +
    (record.projectTitle?.length ?? 0) +
    (record.threadTitle?.length ?? 0) +
    (record.modelId?.length ?? 0);
  for (const tag of record.tags) chars += tag.length + 4;
  if (record.designLink) chars += 120 + record.designLink.frameName.length;
  if (record.changeLink) chars += 160 + (record.changeLink.summary?.length ?? 0);
  return chars * 2;
}

function estimateMemoryBytes(entry: MemoryEntry): number {
  let chars =
    240 +
    entry.id.length +
    entry.text.length +
    (entry.whenCondition?.length ?? 0) +
    (entry.sourceQuote?.length ?? 0) +
    (entry.sourceLabel?.length ?? 0) +
    (entry.workspaceKey?.length ?? 0) +
    (entry.workspaceLabel?.length ?? 0) +
    (entry.projectTitle?.length ?? 0);
  for (const topic of entry.topics) chars += topic.length + 4;
  return chars * 2;
}

export interface ResolvedTurnAttachment {
  artifactId: string;
  version: number;
  kind: ArtifactKind;
  title: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  path: string;
  /** A design: `path` is the folder of its source files. */
  isFolder?: boolean;
  isImage: boolean;
}

export interface TurnAttachmentResolution {
  resolved: ResolvedTurnAttachment[];
  missing: Extract<LibraryAttachmentCheckResult, { ok: false }>[];
}

export interface SessionLaunch {
  appSessionId?: string;
  provider: ProviderKind;
  cwd?: string;
  teammate?: boolean;
}

interface SearchArtifactsInput {
  query?: string;
  kind?: ArtifactKind;
  excludeKind?: ArtifactKind;
  uploads?: ArtifactUploads;
  /** False leaves out the files a Project's team keeps for itself. */
  teamFiles?: boolean;
  projectId?: string;
  tag?: string;
  sortBy?: ArtifactSortBy;
  provider?: ProviderKind;
  includeArchived?: boolean;
  limit?: number;
}

interface ArtifactRow {
  id: string;
  kind: ArtifactKind;
  title: string;
  mime_type: string;
  ext: string;
  size_bytes: number;
  content_hash: string | null;
  source_path: string | null;
  author_kind: ArtifactAuthorKind;
  app_session_id: string | null;
  provider: ProviderKind | null;
  model_id: string | null;
  project_id: string | null;
  project_title: string | null;
  thread_title: string | null;
  tags_json: string;
  preview_text: string;
  design_link_json: string | null;
  change_link_json: string | null;
  version_count: number;
  current_version: number;
  pinned: number;
  archived: number;
  created_at: number;
  updated_at: number;
}

interface ArtifactVersionRow {
  id: string;
  artifact_id: string;
  version: number;
  content_hash: string | null;
  size_bytes: number;
  mime_type: string;
  ext?: string | null;
  preview_text: string;
  design_link_json: string | null;
  change_link_json: string | null;
  note: string | null;
  author_kind: ArtifactAuthorKind;
  app_session_id: string | null;
  provider: ProviderKind | null;
  model_id: string | null;
  created_at: number;
}

interface UserProfileRow {
  preferred_name: string;
  how_to_address: string;
  timezone: string;
  role_title: string;
  working_style: string;
  library_only_harnesses_json: string;
  import_completed_at: number | null;
  updated_at: number;
}

interface SessionContextRow {
  app_session_id: string;
  outputs_dir: string;
  project_id: string | null;
  workspace_key: string | null;
  created_at: number;
}

function normalizeTags(tags?: readonly string[]): string[] {
  if (!tags?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.trim().replace(/^#/, '').slice(0, 40);
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      out.push(clean);
    }
    if (out.length >= 12) break;
  }
  return out;
}

function rowToArtifact(row: ArtifactRow): ArtifactRecord {
  const designLink = parseJson<ArtifactDesignLink | undefined>(row.design_link_json, undefined);
  const changeLink = parseJson<ArtifactChangeLink | undefined>(row.change_link_json, undefined);
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    mimeType: row.mime_type,
    ext: row.ext,
    sizeBytes: row.size_bytes,
    ...(row.content_hash ? { contentHash: row.content_hash } : {}),
    ...(row.source_path ? { sourcePath: row.source_path } : {}),
    authorKind: row.author_kind,
    ...(row.app_session_id ? { appSessionId: row.app_session_id } : {}),
    ...(row.provider ? { provider: row.provider } : {}),
    ...(row.model_id ? { modelId: row.model_id } : {}),
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.project_title ? { projectTitle: row.project_title } : {}),
    ...(row.thread_title ? { threadTitle: row.thread_title } : {}),
    tags: parseJson<string[]>(row.tags_json, []),
    previewText: row.preview_text,
    ...(designLink ? { designLink } : {}),
    ...(changeLink ? { changeLink } : {}),
    versionCount: row.version_count,
    currentVersion: row.current_version,
    pinned: row.pinned === 1,
    archived: row.archived === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function versionExt(versionRow: ArtifactVersionRow | undefined, artifactRow: ArtifactRow): string {
  if (typeof versionRow?.ext === 'string') {
    return versionRow.ext.trim();
  }
  if (versionRow?.mime_type && versionRow.mime_type !== artifactRow.mime_type) {
    return inferMimeAndExt(undefined, versionRow.mime_type, artifactRow.kind).ext;
  }
  return artifactRow.ext;
}

function versionExtCandidates(
  versionRow: ArtifactVersionRow | undefined,
  artifactRow: ArtifactRow,
): string[] {
  const primary = versionExt(versionRow, artifactRow);
  const candidates = [primary];
  if (!candidates.includes(artifactRow.ext)) candidates.push(artifactRow.ext);
  if (!candidates.includes('')) candidates.push('');
  return candidates;
}

function rowToVersion(row: ArtifactVersionRow): ArtifactVersionRecord {
  return {
    id: row.id,
    artifactId: row.artifact_id,
    version: row.version,
    sizeBytes: row.size_bytes,
    mimeType: row.mime_type,
    previewText: row.preview_text,
    ...(row.note ? { note: row.note } : {}),
    authorKind: row.author_kind,
    ...(row.app_session_id ? { appSessionId: row.app_session_id } : {}),
    ...(row.provider ? { provider: row.provider } : {}),
    ...(row.model_id ? { modelId: row.model_id } : {}),
    createdAt: row.created_at,
  };
}

interface VerifiedCaptureEntry {
  signature: string;
  ino: number;
  hasSessionId: boolean;
  artifact: ArtifactRecord;
}

export class LibraryService {
  readonly rootDir: string;
  readonly outputsRootDir: string;
  readonly memory: LibraryMemory;
  readonly tidy: MemoryTidy;
  readonly learning: MemoryLearning;
  private readonly store: LibraryDatabase;
  private readonly objects: LibraryObjectStore;
  readonly userDataDir: string;
  closed = false;
  private readonly listeners = new Set<(info?: { skipAutoTidy?: boolean }) => void>();
  private cachedDefaultSnapshot: LibrarySnapshot | null = null;
  private cachedProfile: LibraryUserProfile | null = null;
  private readonly metaCache = new Map<string, string | null>();
  private readonly deletedProjectPaths = new Set<string>();
  private readonly verifiedCaptures = new Map<string, VerifiedCaptureEntry>();
  private batchDepth = 0;
  private batchDirty = false;
  private batchSkipAutoTidy = true;

  constructor(userDataDir: string) {
    this.userDataDir = resolve(userDataDir);
    this.rootDir = join(this.userDataDir, 'library');
    this.outputsRootDir = join(this.rootDir, 'outputs');
    mkdirSync(this.outputsRootDir, { recursive: true, mode: 0o700 });
    this.store = new LibraryDatabase(join(this.rootDir, 'library.db'));
    this.memory = new LibraryMemory(
      this.store,
      () => {
        this.notifyChanged();
      },
      () => {
        this.cachedDefaultSnapshot = null;
      },
    );
    this.tidy = new MemoryTidy(
      this.store,
      this.memory,
      () => {
        this.notifyChanged();
      },
      () => {
        this.cachedDefaultSnapshot = null;
      },
      () => {
        this.notifyChanged({ skipAutoTidy: true });
      },
    );
    this.learning = new MemoryLearning(
      this.store,
      this.memory,
      () => this.tidy.model,
      () => {
        this.notifyChanged();
      },
    );
    this.objects = new LibraryObjectStore(join(this.rootDir, 'objects'));
    this.warmMetaCache();
    try {
      this.deduplicateDesignArtifacts();
      this.foldProjectRepeats();
    } catch (error) {
      console.warn('Library startup backfill failed:', errMsg(error));
    }
  }

  private warmMetaCache(): void {
    this.metaCache.clear();
    this.deletedProjectPaths.clear();
    const rows = this.store
      .stmt("SELECT key, value FROM library_meta WHERE key GLOB 'capture:*' OR key GLOB 'folded:*'")
      .all() as unknown as { key: string; value: string }[];
    for (const row of rows) {
      this.metaCache.set(row.key, row.value);
      if (row.value === 'deleted') {
        const deletedPath = projectDeletedPathFromKey(row.key);
        if (deletedPath !== null) this.deletedProjectPaths.add(deletedPath);
      }
    }
  }

  private tx<T>(fn: () => T): T {
    try {
      return this.store.transaction(fn);
    } catch (error) {
      // A rolled-back transaction may have mutated in-memory caches; resync cleanly.
      this.warmMetaCache();
      this.verifiedCaptures.clear();
      this.cachedProfile = null;
      this.cachedDefaultSnapshot = null;
      throw error;
    }
  }

  /** Batches multiple capture/index writes into one SQLite transaction and one change notification. */
  inBatch<T>(fn: () => T): T {
    this.batchDepth += 1;
    try {
      return this.tx(fn);
    } finally {
      this.batchDepth -= 1;
      if (this.batchDepth === 0 && this.batchDirty) {
        const skipAutoTidy = this.batchSkipAutoTidy;
        this.batchDirty = false;
        this.batchSkipAutoTidy = true;
        this.notifyChanged(skipAutoTidy ? { skipAutoTidy: true } : undefined);
      }
    }
  }

  private syncArtifactTags(artifactId: string, tags: readonly string[]): void {
    this.store.stmt('DELETE FROM artifact_tags WHERE artifact_id = ?').run(artifactId);
    if (tags.length === 0) return;
    const insertTag = this.store.stmt(
      'INSERT OR IGNORE INTO artifact_tags (artifact_id, tag, tag_lower) VALUES (?, ?, ?)',
    );
    for (const tag of tags) {
      const clean = tag.trim();
      if (clean) insertTag.run(artifactId, clean, clean.toLowerCase());
    }
  }

  /**
   * One-time upgrade: project files captured before repeats were folded, one
   * card per run, become versions of the newest card with the same title and format.
   */
  private foldProjectRepeats(): void {
    const key = 'fold_project_repeats_v1';
    if (this.hasMetaKey(key)) return;
    this.store.transaction(() => {
      const rows = this.store.db
        .prepare(
          `SELECT * FROM artifacts
           WHERE archived = 0 AND project_id IS NOT NULL AND source_path IS NOT NULL
             AND ${PROJECT_FILE_SQL}
           ORDER BY updated_at DESC`,
        )
        .all() as unknown as ArtifactRow[];
      const groups = new Map<string, ArtifactRow[]>();
      for (const row of rows) {
        const key = JSON.stringify([row.project_id, row.title, row.ext, row.kind]);
        const group = groups.get(key);
        if (group) group.push(row);
        else groups.set(key, [row]);
      }
      const versionsOf = this.store.db.prepare(
        'SELECT id, artifact_id, version FROM artifact_versions WHERE artifact_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, version',
      );
      const moveVersion = this.store.db.prepare(
        'UPDATE artifact_versions SET artifact_id = ?, version = ? WHERE id = ?',
      );
      const settleVersions = this.store.db.prepare(
        'UPDATE artifact_versions SET version = -version WHERE artifact_id = ?',
      );
      const updateKeeper = this.store.db.prepare(
        'UPDATE artifacts SET version_count = ?, current_version = ?, pinned = ?, tags_json = ?, is_upload = ?, is_project_file = ? WHERE id = ?',
      );
      const deleteRow = this.store.db.prepare('DELETE FROM artifacts WHERE id = ?');
      const deleteFts = this.store.hasFts5
        ? this.store.db.prepare('DELETE FROM artifacts_fts WHERE artifact_id = ?')
        : null;
      for (const group of groups.values()) {
        if (group.length < 2) continue;
        const [keeper, ...repeats] = group;
        const ids = group.map((row) => row.id);
        const versions = versionsOf.all(JSON.stringify(ids)) as unknown as {
          id: string;
          artifact_id: string;
          version: number;
        }[];
        const current =
          versions.findIndex(
            (version) =>
              version.artifact_id === keeper.id && version.version === keeper.current_version,
          ) + 1;
        if (!current) throw new Error(`Missing current version for Library artifact ${keeper.id}.`);
        // Negative first, so renumbering never collides with a version in place.
        versions.forEach((version, index) => {
          moveVersion.run(keeper.id, -(index + 1), version.id);
        });
        settleVersions.run(keeper.id);
        keeper.tags_json = JSON.stringify([
          ...new Set(group.flatMap((row) => parseJson<string[]>(row.tags_json, []))),
        ]);
        const mergedKeeperTags = parseJson<string[]>(keeper.tags_json, []);
        const flags = artifactFlags(keeper.author_kind, mergedKeeperTags);
        updateKeeper.run(
          versions.length,
          current,
          Number(group.some((row) => row.pinned)),
          keeper.tags_json,
          flags.isUpload,
          flags.isProjectFile,
          keeper.id,
        );
        this.syncArtifactTags(keeper.id, mergedKeeperTags);
        this.syncArtifactFts(keeper);
        for (const repeat of repeats) {
          if (repeat.source_path) {
            this.setMetaKey(`${PROJECT_SOURCE_PREFIX}${repeat.source_path}`, keeper.id);
          }
          this.setMetaKey(`${FOLDED_PREFIX}${repeat.id}`, keeper.id);
          deleteRow.run(repeat.id);
          deleteFts?.run(repeat.id);
        }
      }
      this.setMetaKey(key, String(Date.now()));
    });
  }

  /**
   * One-time upgrade: removes duplicate Canvas design artifacts that share the
   * same (canvasId, frameId) pair (caused by earlier `canvas://` sourcePath resolution)
   * and clears bogus `canvas:/` filesystem source_path values.
   */
  private deduplicateDesignArtifacts(): void {
    const key = 'dedup_design_artifacts_v1';
    if (this.hasMetaKey(key)) return;
    const now = Date.now();
    this.store.transaction(() => {
      const rows = this.store.db
        .prepare(
          "SELECT * FROM artifacts WHERE kind = 'design' AND archived = 0 ORDER BY version_count DESC, updated_at DESC",
        )
        .all() as unknown as ArtifactRow[];
      const seen = new Set<string>();
      const delRow = this.store.db.prepare('DELETE FROM artifacts WHERE id = ?');
      const delFts = this.store.hasFts5
        ? this.store.db.prepare('DELETE FROM artifacts_fts WHERE artifact_id = ?')
        : null;
      const clearFakePath = this.store.db.prepare(
        'UPDATE artifacts SET source_path = NULL WHERE id = ?',
      );

      for (const row of rows) {
        const link = parseJson<ArtifactDesignLink | undefined>(row.design_link_json, undefined);
        if (!link?.canvasId || !link.frameId) continue;
        const pairKey = `${link.canvasId}:${link.frameId}`;
        if (seen.has(pairKey)) {
          delRow.run(row.id);
          delFts?.run(row.id);
          continue;
        }
        seen.add(pairKey);
        if (row.source_path && /(?:^|\/)canvas:\//.test(row.source_path)) {
          clearFakePath.run(row.id);
        }
      }
      this.setMetaKey(key, String(now));
    });
  }

  hasMetaKey(key: string): boolean {
    return this.metaValue(key) !== undefined;
  }

  // The card a folded repeat joined answers for its old id.
  private liveId(id: string): string {
    return this.metaValue(`${FOLDED_PREFIX}${id}`) ?? id;
  }

  metaValue(key: string): string | undefined {
    const cached = this.metaCache.get(key);
    if (cached !== undefined) return cached ?? undefined;
    const value = this.store.getMeta(key);
    this.metaCache.set(key, value ?? null);
    return value;
  }

  setMetaKey(key: string, value: string): void {
    this.store.setMeta(key, value);
    this.metaCache.set(key, value);
    if (value === 'deleted') {
      const deletedPath = projectDeletedPathFromKey(key);
      if (deletedPath !== null) this.deletedProjectPaths.add(deletedPath);
    }
  }

  /** Fast O(1) check for already-verified unchanged files in the current process. */
  getVerifiedCapture(
    path: string,
    signature: string,
    ino: number,
    origin: ArtifactOrigin,
  ): { artifact: ArtifactRecord; changed: false } | null {
    const key = captureFileKey(path, origin.projectId);
    const entry = this.verifiedCaptures.get(key);
    if (entry?.signature !== signature || entry.ino !== ino) return null;
    // If a session attribution arrived after startup discovery, fall through once to attribute it.
    if (!entry.hasSessionId && origin.appSessionId) return null;
    return { artifact: entry.artifact, changed: false };
  }

  recordVerifiedCapture(
    path: string,
    signature: string,
    ino: number,
    origin: ArtifactOrigin,
    artifact: ArtifactRecord,
  ): void {
    const key = captureFileKey(path, origin.projectId);
    this.verifiedCaptures.set(key, {
      signature,
      ino,
      hasSessionId: Boolean(artifact.appSessionId),
      artifact,
    });
  }

  runBackfill(projectTitles: ReadonlyMap<string, string> = new Map()) {
    return runWorkspaceBackfill(this, projectTitles);
  }

  onChange(listener: (info?: { skipAutoTidy?: boolean }) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyChanged(info?: { skipAutoTidy?: boolean }): void {
    this.cachedDefaultSnapshot = null;
    if (this.batchDepth > 0) {
      this.batchDirty = true;
      if (!info?.skipAutoTidy) this.batchSkipAutoTidy = false;
      return;
    }
    for (const listener of this.listeners) {
      try {
        listener(info);
      } catch {
        // Isolate listener failures from database writes.
      }
    }
  }

  // ── Session Context (prompt-cache-stable framing + DROIDEX_OUTPUTS) ──

  private sessionOutputsDir(appSessionId: string): string {
    const existing = this.getSessionContext(appSessionId);
    if (existing) return existing.outputsDir;
    const safeId = appSessionId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
    const dir = join(this.outputsRootDir, safeId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  bindSessionContext(contextId: string, appSessionId: string): void {
    if (contextId !== appSessionId)
      this.store
        .stmt('UPDATE session_context SET app_session_id = ? WHERE app_session_id = ?')
        .run(appSessionId, contextId);
  }

  prepareSessionContext(input: {
    appSessionId: string;
    projectId?: string;
    workspaceKey?: string;
  }): SessionContextRecord {
    const existing = this.getSessionContext(input.appSessionId);
    if (existing) return existing;

    const outputsDir = this.sessionOutputsDir(input.appSessionId);
    const now = Date.now();
    const record: SessionContextRecord = {
      appSessionId: input.appSessionId,
      outputsDir,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.workspaceKey ? { workspaceKey: input.workspaceKey } : {}),
      createdAt: now,
    };

    this.store
      .stmt(
        `INSERT OR REPLACE INTO session_context
          (app_session_id, outputs_dir, project_id, workspace_key, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        record.appSessionId,
        record.outputsDir,
        record.projectId ?? null,
        record.workspaceKey ?? null,
        record.createdAt,
      );
    return record;
  }

  getSessionContext(appSessionId: string): SessionContextRecord | undefined {
    const row = this.store
      .stmt('SELECT * FROM session_context WHERE app_session_id = ?')
      .get(appSessionId) as SessionContextRow | undefined;
    if (!row) return undefined;
    return {
      appSessionId: row.app_session_id,
      outputsDir: row.outputs_dir,
      ...(row.project_id ? { projectId: row.project_id } : {}),
      ...(row.workspace_key ? { workspaceKey: row.workspace_key } : {}),
      createdAt: row.created_at,
    };
  }

  /** What a new chat outside any Project launches with. Its id may not be known yet. */
  prepareLaunch({ appSessionId, provider, cwd, teammate }: SessionLaunch) {
    const contextId = appSessionId ?? randomUUID();
    const ctx = this.prepareSessionContext({
      appSessionId: contextId,
      workspaceKey: cwd?.trim() ? cwd.trim() : undefined,
    });
    return {
      bindSession: (id: string) => {
        this.bindSessionContext(contextId, id);
      },
      ...this.launchOptions(provider, ctx, teammate),
    };
  }

  /** The same for a chat that opens again, in the folder and scope it had. */
  restoreLaunch({
    appSessionId,
    provider,
    cwd,
    teammate,
  }: SessionLaunch & { appSessionId: string }) {
    const ctx =
      this.getSessionContext(appSessionId) ??
      this.prepareSessionContext({
        appSessionId,
        workspaceKey: cwd?.trim() ? cwd.trim() : undefined,
      });
    return this.launchOptions(provider, ctx, teammate);
  }

  /** Library options for a provider launch; the memory header is built fresh each time. */
  private launchOptions(provider: ProviderKind, ctx: SessionContextRecord, teammate?: boolean) {
    // "No slot, no header": a harness without a native system prompt slot must never receive memory headers in user messages.
    const systemPromptAppend = takesHeader(provider)
      ? this.previewHeader({
          provider,
          projectId: ctx.projectId,
          workspaceKey: ctx.workspaceKey,
          teammate,
        }).text
      : '';
    const extraEnv: Record<string, string> = { DROIDEX_OUTPUTS: ctx.outputsDir };
    const disableNativeMemory = this.isLibraryOnlyHarness(provider);
    if (provider === 'claude' && disableNativeMemory) {
      extraEnv.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
    }
    return {
      ...(systemPromptAppend ? { systemPromptAppend } : {}),
      extraEnv,
      ...(disableNativeMemory ? { disableNativeMemory: true } : {}),
    };
  }

  // ── Profile & Settings ──

  getProfile(): LibraryUserProfile {
    if (this.cachedProfile) return this.cachedProfile;
    const row = this.store.stmt('SELECT * FROM user_profile WHERE id = 1').get() as
      | UserProfileRow
      | undefined;
    if (!row) {
      this.cachedProfile = {
        preferredName: '',
        howToAddress: '',
        timezone: '',
        roleTitle: '',
        workingStyle: '',
        libraryOnlyHarnesses: libraryOnlyHarnesses({}),
        updatedAt: 0,
      };
      return this.cachedProfile;
    }
    const parsedHarnesses = parseJson<Partial<Record<LibraryHarnessKey, boolean>>>(
      row.library_only_harnesses_json,
      {},
    );
    this.cachedProfile = {
      preferredName: row.preferred_name,
      howToAddress: row.how_to_address,
      timezone: row.timezone,
      roleTitle: row.role_title,
      workingStyle: row.working_style,
      libraryOnlyHarnesses: libraryOnlyHarnesses(parsedHarnesses),
      ...(row.import_completed_at ? { importCompletedAt: row.import_completed_at } : {}),
      updatedAt: row.updated_at,
    };
    return this.cachedProfile;
  }

  updateProfile(patch: Partial<Omit<LibraryUserProfile, 'updatedAt'>>): LibraryUserProfile {
    const current = this.getProfile();
    const next: LibraryUserProfile = {
      preferredName:
        patch.preferredName !== undefined
          ? patch.preferredName.trim().slice(0, 80)
          : current.preferredName,
      howToAddress:
        patch.howToAddress !== undefined
          ? patch.howToAddress.trim().slice(0, 120)
          : current.howToAddress,
      timezone:
        patch.timezone !== undefined ? patch.timezone.trim().slice(0, 80) : current.timezone,
      roleTitle:
        patch.roleTitle !== undefined ? patch.roleTitle.trim().slice(0, 120) : current.roleTitle,
      workingStyle:
        patch.workingStyle !== undefined
          ? patch.workingStyle.trim().slice(0, 1000)
          : current.workingStyle,
      libraryOnlyHarnesses: patch.libraryOnlyHarnesses
        ? libraryOnlyHarnesses(patch.libraryOnlyHarnesses)
        : current.libraryOnlyHarnesses,
      ...(patch.importCompletedAt !== undefined
        ? { importCompletedAt: patch.importCompletedAt }
        : current.importCompletedAt !== undefined
          ? { importCompletedAt: current.importCompletedAt }
          : {}),
      updatedAt: Date.now(),
    };
    this.store
      .stmt(
        `INSERT INTO user_profile
          (id, preferred_name, how_to_address, timezone, role_title, working_style, library_only_harnesses_json, import_completed_at, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
          preferred_name = excluded.preferred_name,
          how_to_address = excluded.how_to_address,
          timezone = excluded.timezone,
          role_title = excluded.role_title,
          working_style = excluded.working_style,
          library_only_harnesses_json = excluded.library_only_harnesses_json,
          import_completed_at = excluded.import_completed_at,
          updated_at = excluded.updated_at`,
      )
      .run(
        next.preferredName,
        next.howToAddress,
        next.timezone,
        next.roleTitle,
        next.workingStyle,
        JSON.stringify(next.libraryOnlyHarnesses),
        next.importCompletedAt ?? null,
        next.updatedAt,
      );
    this.cachedProfile = next;
    this.notifyChanged();
    return next;
  }

  isLibraryOnlyHarness(provider: ProviderKind): boolean {
    return takesHeader(provider) && this.getProfile().libraryOnlyHarnesses[provider];
  }

  // ── Artifacts ──

  private readBotOwnership(artifactId: string): BotArtifactOwnership | undefined {
    return parseJson<BotArtifactOwnership | undefined>(
      this.metaValue(`${BOT_ARTIFACT_PREFIX}${artifactId}`),
      undefined,
    );
  }

  private scanSourcePathConflictsOutsideTx(
    rawSourcePath: string,
    canonicalSourcePath: string,
    fileIdentity: FileIdentity | undefined,
  ): SourcePathPrecheck {
    const resolvedRaw = resolve(rawSourcePath);
    const targetIdentity = fileIdentity ?? statFileIdentity(canonicalSourcePath);
    const conflictIds = new Set<string>();

    const artifactSources = this.store.db
      .prepare(
        'SELECT id, source_path FROM artifacts WHERE source_path IS NOT NULL AND archived = 0',
      )
      .all() as unknown as { id: string; source_path: string }[];
    for (const row of artifactSources) {
      if (
        sourcePathAliasesTarget(row.source_path, resolvedRaw, canonicalSourcePath, targetIdentity)
      ) {
        conflictIds.add(row.id);
      }
    }

    const foldedSources = this.store.db
      .prepare('SELECT key, value FROM library_meta WHERE key GLOB ?')
      .all(`${PROJECT_SOURCE_PREFIX}*`) as unknown as { key: string; value: string }[];
    for (const { key, value } of foldedSources) {
      const recordedPath = key.slice(PROJECT_SOURCE_PREFIX.length);
      if (sourcePathAliasesTarget(recordedPath, resolvedRaw, canonicalSourcePath, targetIdentity)) {
        conflictIds.add(this.liveId(value));
      }
    }

    return { resolvedRaw, canonicalSourcePath, conflictIds };
  }

  private findSourcePathConflictsInTx(precheck: SourcePathPrecheck): ArtifactRow[] {
    const matched = new Map<string, ArtifactRow>();
    const directSql = CASE_INSENSITIVE_PATHS
      ? 'SELECT * FROM artifacts WHERE (source_path = ? COLLATE NOCASE OR source_path = ? COLLATE NOCASE) AND archived = 0'
      : 'SELECT * FROM artifacts WHERE source_path IN (?, ?) AND archived = 0';
    const byDirect = this.store.db
      .prepare(directSql)
      .all(precheck.resolvedRaw, precheck.canonicalSourcePath) as unknown as ArtifactRow[];
    for (const row of byDirect) matched.set(row.id, row);

    const exactKeys =
      precheck.resolvedRaw === precheck.canonicalSourcePath
        ? [`${PROJECT_SOURCE_PREFIX}${precheck.canonicalSourcePath}`]
        : [
            `${PROJECT_SOURCE_PREFIX}${precheck.resolvedRaw}`,
            `${PROJECT_SOURCE_PREFIX}${precheck.canonicalSourcePath}`,
          ];
    for (const key of exactKeys) {
      const ownerId = this.metaValue(key);
      if (ownerId) precheck.conflictIds.add(this.liveId(ownerId));
    }

    const byIdStmt = this.store.db.prepare('SELECT * FROM artifacts WHERE id = ? AND archived = 0');
    for (const id of precheck.conflictIds) {
      if (matched.has(id)) continue;
      const row = byIdStmt.get(id) as ArtifactRow | undefined;
      if (row) matched.set(row.id, row);
    }
    return [...matched.values()];
  }

  private resolveAndAuthorizeBotDestination(
    destination: BotArtifactDestination,
    input: SaveArtifactInput,
    sourcePathPrecheck: SourcePathPrecheck | undefined,
  ): ArtifactRow | undefined {
    const liveTargetId = this.liveId(destination.artifactId);
    if (liveTargetId !== destination.artifactId) {
      throw new LibraryAuthorizationError(
        'foreign-destination',
        `Refused Bot Library save: artifact "${destination.artifactId}" resolves to folded artifact "${liveTargetId}".`,
      );
    }

    const rowById = this.store.db
      .prepare('SELECT * FROM artifacts WHERE id = ?')
      .get(destination.artifactId) as ArtifactRow | undefined;
    const rawDesignRow = input.designLink ? this.designRow(input.designLink) : undefined;
    const rowByDesign = rawDesignRow && !rawDesignRow.archived ? rawDesignRow : undefined;
    const rowsBySourcePath = sourcePathPrecheck
      ? this.findSourcePathConflictsInTx(sourcePathPrecheck)
      : [];

    if (destination.kind === 'new') {
      assertNewBotDestinationFree(destination.artifactId, rowById, rowByDesign, rowsBySourcePath);
      return undefined;
    }
    return assertVersionBotDestinationOwned(
      destination,
      rowById,
      this.readBotOwnership(destination.artifactId),
      rowByDesign,
      rowsBySourcePath,
    );
  }

  reconcileBotWrite(destination: BotArtifactDestination): BotWriteReceipt | undefined {
    validateBotDestination(destination, {});
    if (destination.writeKey !== undefined) {
      const recorded = parseJson<RecordedBotWrite | undefined>(
        this.metaValue(`${BOT_WRITE_PREFIX}${destination.writeKey}`),
        undefined,
      );
      if (!recorded) return undefined;
      if (recorded.artifactId !== destination.artifactId) {
        throw new LibraryAuthorizationError(
          'conflict',
          `Bot writeKey "${destination.writeKey}" belongs to artifact "${recorded.artifactId}", not "${destination.artifactId}".`,
        );
      }
      const row = this.store.db
        .prepare('SELECT * FROM artifacts WHERE id = ?')
        .get(recorded.artifactId) as ArtifactRow | undefined;
      const versionRow = this.store.db
        .prepare('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?')
        .get(recorded.artifactId, recorded.version) as ArtifactVersionRow | undefined;
      if (!row || !versionRow) return undefined;
      const contentHash = versionRow.content_hash ?? recorded.contentHash;
      return {
        artifact: rowToArtifact(projectVersionRow(row, versionRow)),
        version: recorded.version,
        ...(contentHash ? { contentHash } : {}),
      };
    }

    if (this.liveId(destination.artifactId) !== destination.artifactId) return undefined;
    const ownership = this.readBotOwnership(destination.artifactId);
    if (!ownership) return undefined;
    if (
      destination.commitmentId !== undefined &&
      ownership.commitmentId !== destination.commitmentId
    ) {
      return undefined;
    }
    const targetVersion = destination.kind === 'new' ? 1 : destination.expectedVersion + 1;
    const row = this.store.db
      .prepare('SELECT * FROM artifacts WHERE id = ? AND project_id IS NULL')
      .get(destination.artifactId) as ArtifactRow | undefined;
    if (!row || row.author_kind === 'user') return undefined;
    const versionRow = this.store.db
      .prepare('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?')
      .get(destination.artifactId, targetVersion) as ArtifactVersionRow | undefined;
    if (!versionRow) return undefined;
    return {
      artifact: rowToArtifact(projectVersionRow(row, versionRow)),
      version: targetVersion,
      ...(versionRow.content_hash ? { contentHash: versionRow.content_hash } : {}),
    };
  }

  saveArtifact(
    input: SaveArtifactInput,
    knownHash?: string,
    projectCapture = false,
  ): ArtifactRecord {
    return this.saveArtifactInternal(input, knownHash, projectCapture);
  }

  private saveArtifactInternal(
    input: SaveArtifactInput,
    knownHash?: string,
    projectCapture = false,
    botFingerprintOverride?: BotFingerprintOverride,
  ): ArtifactRecord {
    const botDestination = input.botDestination;
    if (botDestination) {
      validateBotDestination(botDestination, input);
    }

    const now = input.capturedAt ?? Date.now();
    let bytes: Buffer | null = null;
    const rawSourcePath = input.sourcePath?.trim();
    let normalizedSourcePath: string | undefined;
    let botSourceIdentity: FileIdentity | undefined;

    if (botDestination) {
      const resolvedBotSource = resolveBotSourceInput(
        rawSourcePath,
        botDestination.allowedSourceRoots,
        input.content === undefined,
      );
      normalizedSourcePath = resolvedBotSource.sourcePath;
      botSourceIdentity = resolvedBotSource.fileIdentity;
      bytes = resolvedBotSource.bytes;
      if (input.content !== undefined) {
        bytes = Buffer.isBuffer(input.content) ? input.content : Buffer.from(input.content, 'utf8');
      }
    } else {
      normalizedSourcePath =
        rawSourcePath && !URL_SCHEME_PATTERN.test(rawSourcePath)
          ? resolve(rawSourcePath)
          : undefined;

      if (input.content !== undefined) {
        bytes = Buffer.isBuffer(input.content) ? input.content : Buffer.from(input.content, 'utf8');
      } else if (normalizedSourcePath && existsSync(normalizedSourcePath)) {
        bytes = readLocalArtifactFile(normalizedSourcePath);
      }
    }

    const kind: ArtifactKind =
      input.kind ??
      (input.designLink
        ? 'design'
        : input.changeLink
          ? 'change'
          : inferArtifactKind(normalizedSourcePath ?? input.title, input.mimeType));

    const inferred = inferMimeAndExt(
      normalizedSourcePath ?? (input.ext !== undefined ? `file${input.ext}` : input.title),
      input.mimeType,
      kind,
      bytes,
    );
    const mimeType = inferred.mimeType;
    const ext = input.ext ?? inferred.ext;

    const contentHash = bytes
      ? (knownHash ?? createHash('sha256').update(bytes).digest('hex'))
      : null;
    const previewText = bytes
      ? buildPreviewText(bytes, mimeType, ext)
      : input.designLink
        ? `${input.designLink.frameName}${input.designLink.revision ? ` (${input.designLink.revision})` : ''}`
        : (input.changeLink?.summary ?? input.changeLink?.branch ?? '');
    const sizeBytes = bytes?.byteLength ?? 0;

    const title = (
      input.title || (normalizedSourcePath ? basename(normalizedSourcePath) : 'Untitled')
    )
      .trim()
      .slice(0, 160);
    const authorKind: ArtifactAuthorKind = input.authorKind ?? 'user';
    const destinationExpectedVersion =
      botDestination?.kind === 'version' ? botDestination.expectedVersion : null;
    const writeFingerprint =
      botDestination?.writeKey !== undefined
        ? botWriteFingerprint({
            destination: botDestination,
            kind,
            title: botFingerprintOverride ? botFingerprintOverride.title : title,
            expectedVersion: botFingerprintOverride
              ? botFingerprintOverride.expectedVersion
              : destinationExpectedVersion,
            ext,
            mimeType,
            contentHash,
            sourcePath: normalizedSourcePath,
            tags: input.tags,
            note: input.note,
            designLink: input.designLink,
            changeLink: input.changeLink,
          })
        : undefined;

    // Resolve filesystem aliases (symlinks, case variants, hard links) outside the write lock.
    const sourcePathPrecheck =
      botDestination && rawSourcePath && normalizedSourcePath
        ? this.scanSourcePathConflictsOutsideTx(
            rawSourcePath,
            normalizedSourcePath,
            botSourceIdentity,
          )
        : undefined;

    const saved = this.tx(() => {
      let existing: ArtifactRow | undefined;
      if (botDestination) {
        if (botDestination.writeKey !== undefined) {
          const recorded = parseJson<RecordedBotWrite | undefined>(
            this.metaValue(`${BOT_WRITE_PREFIX}${botDestination.writeKey}`),
            undefined,
          );
          if (recorded) {
            if (
              recorded.artifactId !== botDestination.artifactId ||
              recorded.fingerprint !== writeFingerprint
            ) {
              throw new LibraryAuthorizationError(
                'conflict',
                `Refused Bot Library save: writeKey "${botDestination.writeKey}" was already committed for a different write.`,
              );
            }
            const committedRow = this.store
              .stmt('SELECT * FROM artifacts WHERE id = ?')
              .get(recorded.artifactId) as ArtifactRow | undefined;
            const committedVersion = this.store
              .stmt('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?')
              .get(recorded.artifactId, recorded.version) as ArtifactVersionRow | undefined;
            if (!committedRow || !committedVersion) {
              throw new LibraryAuthorizationError(
                'stale-version',
                `Refused Bot Library retry: committed artifact "${recorded.artifactId}" version ${String(recorded.version)} no longer exists.`,
              );
            }
            return {
              artifact: rowToArtifact(projectVersionRow(committedRow, committedVersion)),
              replayed: true,
            };
          }
        }
        existing = this.resolveAndAuthorizeBotDestination(
          botDestination,
          input,
          sourcePathPrecheck,
        );
      } else {
        // Locate existing artifact to add a new version if saving to same id, same Canvas frame, or same sourcePath.
        if (input.id) {
          existing = this.store.stmt('SELECT * FROM artifacts WHERE id = ?').get(input.id) as
            | ArtifactRow
            | undefined;
        }
        if (!existing && input.designLink) {
          existing = this.designRow(input.designLink);
          if (existing?.archived) existing = undefined;
        }
        if (!existing && normalizedSourcePath) {
          existing = this.store
            .stmt(
              'SELECT * FROM artifacts WHERE source_path = ? AND project_id IS ? AND archived = 0 ORDER BY updated_at DESC LIMIT 1',
            )
            .get(normalizedSourcePath, input.projectId ?? null) as ArtifactRow | undefined;
        }
      }

      const inheritedType =
        botDestination !== undefined &&
        existing &&
        input.kind === undefined &&
        input.mimeType === undefined &&
        input.ext === undefined &&
        !normalizedSourcePath
          ? { mimeType: existing.mime_type, ext: existing.ext }
          : undefined;
      const effectiveMimeType = inheritedType?.mimeType ?? mimeType;
      const effectiveExt = inheritedType?.ext ?? ext;
      const effectivePreviewText =
        inheritedType && bytes
          ? buildPreviewText(bytes, effectiveMimeType, effectiveExt)
          : previewText;

      const stored = bytes ? this.objects.put(bytes, effectiveExt, contentHash ?? undefined) : null;
      const recordBotWrite = (artifact: ArtifactRecord) => {
        if (botDestination?.writeKey !== undefined && writeFingerprint !== undefined) {
          const receipt: RecordedBotWrite = {
            artifactId: artifact.id,
            version: artifact.currentVersion,
            contentHash: artifact.contentHash ?? null,
            fingerprint: writeFingerprint,
          };
          this.setMetaKey(`${BOT_WRITE_PREFIX}${botDestination.writeKey}`, JSON.stringify(receipt));
        }
      };

      if (existing) {
        // Avoid redundant duplicate version when content hash & design revision are identical.
        const existingDesign = parseJson<ArtifactDesignLink | undefined>(
          existing.design_link_json,
          undefined,
        );
        const nextExt = stored !== null ? effectiveExt : existing.ext;
        const unchangedBytes =
          stored !== null &&
          existing.content_hash !== null &&
          stored.contentHash === existing.content_hash &&
          nextExt === existing.ext;
        const unchangedDesign =
          input.designLink !== undefined &&
          existingDesign?.revision !== undefined &&
          existingDesign.revision === input.designLink.revision;

        const mergedTags =
          input.tags !== undefined
            ? normalizeTags(input.tags)
            : parseJson<string[]>(existing.tags_json, []);
        const flags = artifactFlags(existing.author_kind, mergedTags);

        if (unchangedBytes || unchangedDesign) {
          this.store
            .stmt(
              `UPDATE artifacts SET title = ?, tags_json = ?, is_upload = ?, is_project_file = ?, updated_at = ? WHERE id = ?`,
            )
            .run(
              title || existing.title,
              JSON.stringify(mergedTags),
              flags.isUpload,
              flags.isProjectFile,
              now,
              existing.id,
            );
          if (input.tags !== undefined) this.syncArtifactTags(existing.id, mergedTags);
          const refreshed = this.store
            .stmt('SELECT * FROM artifacts WHERE id = ?')
            .get(existing.id) as unknown as ArtifactRow;
          this.syncArtifactFts(refreshed);
          const artifact = rowToArtifact(refreshed);
          recordBotWrite(artifact);
          return { artifact, replayed: false };
        }

        const nextVersion = existing.version_count + 1;
        let keepCurrent = false;
        if (projectCapture && normalizedSourcePath) {
          this.setMetaKey(`${PROJECT_SOURCE_PREFIX}${normalizedSourcePath}`, existing.id);
          if (existing.source_path && existing.source_path !== normalizedSourcePath) {
            this.setMetaKey(`${PROJECT_SOURCE_PREFIX}${existing.source_path}`, existing.id);
          }
          const current = this.store
            .stmt('SELECT created_at FROM artifact_versions WHERE artifact_id = ? AND version = ?')
            .get(existing.id, existing.current_version);
          if (typeof current?.created_at !== 'number') {
            throw new Error(`Missing current version for Library artifact ${existing.id}.`);
          }
          keepCurrent = now < current.created_at;
        }

        this.store
          .stmt(
            `INSERT INTO artifact_versions
              (id, artifact_id, version, content_hash, size_bytes, mime_type, ext, preview_text, design_link_json, change_link_json, note, author_kind, app_session_id, provider, model_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            existing.id,
            nextVersion,
            stored?.contentHash ?? null,
            sizeBytes,
            effectiveMimeType,
            effectiveExt,
            effectivePreviewText,
            input.designLink ? JSON.stringify(input.designLink) : existing.design_link_json,
            input.changeLink ? JSON.stringify(input.changeLink) : existing.change_link_json,
            input.note?.trim() ?? null,
            authorKind,
            input.appSessionId ?? existing.app_session_id,
            input.provider ?? existing.provider,
            input.modelId ?? existing.model_id,
            now,
          );

        if (keepCurrent) {
          this.store
            .stmt('UPDATE artifacts SET version_count = ? WHERE id = ?')
            .run(nextVersion, existing.id);
          const artifact = rowToArtifact({ ...existing, version_count: nextVersion });
          recordBotWrite(artifact);
          return { artifact, replayed: false };
        }

        this.store
          .stmt(
            `UPDATE artifacts SET
              title = ?, mime_type = ?, ext = ?, size_bytes = ?, content_hash = ?,
              tags_json = ?, is_upload = ?, is_project_file = ?, preview_text = ?,
              design_link_json = ?, change_link_json = ?,
              version_count = ?, current_version = ?, updated_at = ?,
              app_session_id = ?, provider = ?, model_id = ?, thread_title = ?, project_id = ?, project_title = ?,
              source_path = ?
             WHERE id = ?`,
          )
          .run(
            title || existing.title,
            effectiveMimeType,
            nextExt,
            sizeBytes,
            stored?.contentHash ?? existing.content_hash,
            JSON.stringify(mergedTags),
            flags.isUpload,
            flags.isProjectFile,
            effectivePreviewText,
            input.designLink ? JSON.stringify(input.designLink) : existing.design_link_json,
            input.changeLink ? JSON.stringify(input.changeLink) : existing.change_link_json,
            nextVersion,
            nextVersion,
            now,
            input.appSessionId ?? existing.app_session_id,
            input.provider ?? existing.provider,
            input.modelId ?? existing.model_id,
            input.threadTitle ?? existing.thread_title,
            input.projectId ?? existing.project_id,
            input.projectTitle ?? existing.project_title,
            normalizedSourcePath ?? existing.source_path,
            existing.id,
          );
        if (input.tags !== undefined) this.syncArtifactTags(existing.id, mergedTags);

        const refreshed = this.store
          .stmt('SELECT * FROM artifacts WHERE id = ?')
          .get(existing.id) as unknown as ArtifactRow;
        this.syncArtifactFts(refreshed);
        const artifact = rowToArtifact(refreshed);
        recordBotWrite(artifact);
        return { artifact, replayed: false };
      }

      const id = botDestination?.artifactId ?? input.id ?? randomUUID();
      const tags = normalizeTags(input.tags);
      const flags = artifactFlags(authorKind, tags);
      const designJson = input.designLink ? JSON.stringify(input.designLink) : null;
      const changeJson = input.changeLink ? JSON.stringify(input.changeLink) : null;

      this.store
        .stmt(
          `INSERT INTO artifacts
            (id, kind, title, mime_type, ext, size_bytes, content_hash, source_path, author_kind, app_session_id, provider, model_id, project_id, project_title, thread_title, tags_json, preview_text, design_link_json, change_link_json, version_count, current_version, pinned, archived, is_upload, is_project_file, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, 0, ?, ?, ?, ?)`,
        )
        .run(
          id,
          kind,
          title,
          mimeType,
          ext,
          sizeBytes,
          stored?.contentHash ?? null,
          normalizedSourcePath ?? null,
          authorKind,
          input.appSessionId ?? null,
          input.provider ?? null,
          input.modelId ?? null,
          input.projectId ?? null,
          input.projectTitle ?? null,
          input.threadTitle ?? null,
          JSON.stringify(tags),
          previewText,
          designJson,
          changeJson,
          flags.isUpload,
          flags.isProjectFile,
          now,
          now,
        );

      this.store
        .stmt(
          `INSERT INTO artifact_versions
            (id, artifact_id, version, content_hash, size_bytes, mime_type, ext, preview_text, design_link_json, change_link_json, note, author_kind, app_session_id, provider, model_id, created_at)
           VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          id,
          stored?.contentHash ?? null,
          sizeBytes,
          mimeType,
          ext,
          previewText,
          designJson,
          changeJson,
          input.note?.trim() ?? null,
          authorKind,
          input.appSessionId ?? null,
          input.provider ?? null,
          input.modelId ?? null,
          now,
        );

      if (botDestination) {
        const ownership: BotArtifactOwnership = {
          createdAt: now,
          ...(botDestination.commitmentId !== undefined
            ? { commitmentId: botDestination.commitmentId }
            : {}),
        };
        this.setMetaKey(`${BOT_ARTIFACT_PREFIX}${id}`, JSON.stringify(ownership));
      }
      this.syncArtifactTags(id, tags);
      const created = this.store
        .stmt('SELECT * FROM artifacts WHERE id = ?')
        .get(id) as unknown as ArtifactRow;
      this.syncArtifactFts(created);
      const artifact = rowToArtifact(created);
      recordBotWrite(artifact);
      return { artifact, replayed: false };
    });

    if (!saved.replayed) this.notifyChanged();
    return saved.artifact;
  }

  captureSource(path: string, signature: string, input: SaveArtifactInput) {
    const scopePrefix = input.projectId ? `project:${input.projectId}:` : '';
    const key = captureFileKey(path, input.projectId);
    // Deleting a card marks its path deleted in the card's own scope only.
    const own = this.metaValue(key);
    if (own === 'deleted') return;
    const unscoped = scopePrefix ? this.metaValue(captureFileKey(path)) : undefined;
    const previous = own ?? (unscoped === 'deleted' ? undefined : unscoped);
    const projectId = input.tags?.includes('project') ? input.projectId : undefined;
    let content: Buffer | undefined;
    // A Project capture prefers its own card, then an unattributed one; a chat
    // capture never joins a Project's card; a startup scan matches any card.
    const scope = input.projectId
      ? 'AND (project_id = ? OR (project_id IS NULL AND app_session_id IS NULL))'
      : input.appSessionId
        ? 'AND project_id IS NULL'
        : '';
    // Archived artifacts keep their paths so unarchiving can resume capture.
    const mappedId = this.metaValue(`${PROJECT_SOURCE_PREFIX}${path}`);
    let row = mappedId
      ? (this.store
          .stmt(
            `SELECT * FROM artifacts
             WHERE (source_path = ? OR id = ?) ${scope}
             ORDER BY archived, ${input.projectId ? '(project_id IS NULL), ' : ''}updated_at DESC LIMIT 1`,
          )
          .get(path, mappedId, ...(input.projectId ? [input.projectId] : [])) as
          | ArtifactRow
          | undefined)
      : (this.store
          .stmt(
            `SELECT * FROM artifacts
             WHERE source_path = ? ${scope}
             ORDER BY archived, ${input.projectId ? '(project_id IS NULL), ' : ''}updated_at DESC LIMIT 1`,
          )
          .get(path, ...(input.projectId ? [input.projectId] : [])) as ArtifactRow | undefined);
    // A startup scan knows no owner, so a card deleted in any scope stays deleted for it.
    if (!row && !input.projectId && !input.appSessionId && this.deletedInProject(path)) return;
    if (!row && projectId) {
      content = readFileSync(path);
      const kind = input.kind ?? inferArtifactKind(path, input.mimeType);
      const ext = input.ext ?? inferMimeAndExt(path, input.mimeType, kind).ext;
      row = this.projectRepeat(projectId, capturedTitle(path, content, input), ext, kind);
    }
    if (row?.archived) return;
    const titleKey = `capture:title:${scopePrefix}${path}`;
    const automatic = !row || row.title === this.metaValue(titleKey);
    const upload = input.tags?.includes('attachment') === true;
    if (row && previous?.startsWith(`${signature}:`)) {
      // Profile discovery can precede the matching transcript at startup.
      if (
        row.source_path === path &&
        !row.app_session_id &&
        input.appSessionId &&
        (row.author_kind === 'agent' || upload)
      ) {
        if (
          automatic &&
          (upload || input.title !== basename(path) || input.tags?.includes('image'))
        ) {
          row.title = capturedTitle(path, Buffer.alloc(0), input).slice(0, 160);
          this.setMetaKey(titleKey, row.title);
        }
        row.app_session_id = input.appSessionId;
        row.provider = input.provider ?? null;
        row.model_id = input.modelId ?? null;
        row.thread_title = input.threadTitle ?? null;
        row.project_id = input.projectId ?? row.project_id;
        row.project_title = input.projectTitle ?? row.project_title;
        this.tx(() => {
          this.store
            .stmt(
              'UPDATE artifacts SET app_session_id=?,provider=?,model_id=?,thread_title=?,project_id=?,project_title=?,title=? WHERE id=?',
            )
            .run(
              row.app_session_id,
              row.provider,
              row.model_id,
              row.thread_title,
              row.project_id,
              row.project_title,
              row.title,
              row.id,
            );
          this.store
            .stmt(
              'UPDATE artifact_versions SET app_session_id=?,provider=?,model_id=? WHERE artifact_id=? AND content_hash=? AND app_session_id IS NULL AND author_kind=?',
            )
            .run(
              row.app_session_id,
              row.provider,
              row.model_id,
              row.id,
              row.content_hash,
              row.author_kind,
            );
          this.syncArtifactFts(row);
        });
        this.notifyChanged();
      }
      return { artifact: rowToArtifact(row), changed: false };
    }
    content ??= readFileSync(path);
    // Compare with the last external bytes, not an edit or restore in Library.
    const hash = createHash('sha256').update(content).digest('hex');
    if (row && (row.content_hash === hash || previous?.endsWith(`:${hash}`))) {
      if (projectId && row.source_path !== path) {
        this.setMetaKey(`${PROJECT_SOURCE_PREFIX}${path}`, row.id);
      }
      this.setMetaKey(key, `${signature}:${hash}`);
      return { artifact: rowToArtifact(row), changed: false };
    }
    const artifact = this.saveArtifact(
      {
        ...input,
        id: row?.id,
        content,
        sourcePath: path,
        title: row && !automatic ? row.title : capturedTitle(path, content, input),
        tags: row ? undefined : input.tags,
      },
      hash,
      projectId !== undefined,
    );
    this.setMetaKey(key, `${signature}:${hash}`);
    if (automatic) this.setMetaKey(titleKey, artifact.title);
    return { artifact, changed: true };
  }

  /** Whether the user deleted the card this owner captured from the path. */
  isCaptureDeleted(path: string, projectId?: string): boolean {
    return this.metaValue(captureFileKey(path, projectId)) === 'deleted';
  }

  private deletedInProject(path: string): boolean {
    return this.deletedProjectPaths.has(path);
  }

  /**
   * Tools that write each run to a new folder can keep one version history per deliverable.
   */
  private projectRepeat(
    projectId: string,
    title: string,
    ext: string,
    kind: ArtifactKind,
  ): ArtifactRow | undefined {
    return this.store
      .stmt(
        `SELECT * FROM artifacts
         WHERE project_id = ? AND title = ? AND ext = ? AND kind = ?
           AND archived = 0 AND ${PROJECT_FILE_SQL}
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(projectId, title.trim().slice(0, 160), ext, kind) as ArtifactRow | undefined;
  }

  captureOutputsDir(
    meta: ArtifactOrigin & { appSessionId: string },
    files?: SessionFiles,
  ): ArtifactRecord[] {
    const dir = this.sessionOutputsDir(meta.appSessionId);
    const paths = [...filesUnder(dir)];
    if (paths.length === 0) return [];
    const captured: ArtifactRecord[] = [];
    this.inBatch(() => {
      for (const path of paths) {
        const result = captureFile(
          this,
          { root: this.outputsRootDir, path, from: 'output', title: files?.titleFor(path, dir) },
          meta,
        );
        if (result) captured.push(result.artifact);
      }
    });
    return captured;
  }

  outputSessions(): Map<string, ArtifactOrigin> {
    const rows = this.store
      .stmt('SELECT outputs_dir, app_session_id, project_id FROM session_context')
      .all();
    return new Map(
      rows.map((row) => [
        String(row.outputs_dir),
        {
          appSessionId: String(row.app_session_id),
          projectId: typeof row.project_id === 'string' ? row.project_id : undefined,
        },
      ]),
    );
  }

  /** Where a design's source is: the folder its canvas keeps that revision in, never a copy. */
  private designSource(row: ArtifactRow, version: ArtifactVersionRow | undefined): string | null {
    const link = parseJson<ArtifactDesignLink | undefined>(
      version?.design_link_json ?? row.design_link_json,
      undefined,
    );
    if (!link?.revision) return null;
    const source = revisionSourceDirectory(
      join(this.userDataDir, 'canvases'),
      link.canvasId,
      link.revision,
    );
    return existsSync(source) ? source : null;
  }

  private designRow(input: ArtifactDesignLink) {
    return this.store
      .stmt(
        `SELECT * FROM artifacts WHERE kind='design' AND json_extract(design_link_json,'$.canvasId')=? AND json_extract(design_link_json,'$.frameId')=? ORDER BY archived LIMIT 1`,
      )
      .get(input.canvasId, input.frameId) as ArtifactRow | undefined;
  }

  captureFrame(input: ArtifactDesignLink, capturedAt?: number): boolean {
    if (!input.revision) return false;
    const key = `backfill:canvas:${input.canvasId}:${input.frameId}`;
    const previous = this.metaValue(key);
    if (previous === 'deleted') return false;
    const existing = this.designRow(input);
    if (existing?.archived || (!existing && previous === '1')) return false;
    const link = parseJson<ArtifactDesignLink | undefined>(
      existing?.design_link_json ?? null,
      undefined,
    );
    const renamed = existing && existing.title !== link?.frameName;
    if (link?.revision === input.revision) {
      if (!existing || renamed || existing.title === input.frameName) return false;
      this.store
        .stmt('UPDATE artifacts SET title=?,design_link_json=? WHERE id=?')
        .run(input.frameName, JSON.stringify(input), existing.id);
      this.syncArtifactFts({ ...existing, title: input.frameName });
      this.notifyChanged();
      return true;
    }
    this.linkDesignArtifact({
      ...input,
      capturedAt,
      title: renamed ? existing.title : input.frameName,
    });
    return true;
  }

  private linkDesignArtifact(input: {
    title?: string;
    capturedAt?: number;
    canvasId: string;
    frameId: string;
    frameName: string;
    revision?: string;
    appSessionId?: string;
    provider?: ProviderKind;
    modelId?: string;
    projectId?: string;
    projectTitle?: string;
  }): ArtifactRecord {
    return this.saveArtifact({
      title: input.title ?? (input.frameName || 'Canvas frame'),
      capturedAt: input.capturedAt,
      kind: 'design',
      authorKind: 'agent',
      appSessionId: input.appSessionId,
      provider: input.provider,
      modelId: input.modelId,
      projectId: input.projectId,
      projectTitle: input.projectTitle,
      designLink: {
        canvasId: input.canvasId,
        frameId: input.frameId,
        frameName: input.frameName || 'Canvas frame',
        ...(input.revision ? { revision: input.revision } : {}),
      },
      note: input.revision ? `Canvas revision ${input.revision}` : 'Linked Canvas frame',
    });
  }

  updateArtifact(input: {
    id: string;
    title?: string;
    content?: string;
    tags?: string[];
    pinned?: boolean;
    archived?: boolean;
    note?: string;
    baseVersion?: number;
    restoreVersion?: number;
    botAuthorization?: BotArtifactMutationAuth;
  }): ArtifactRecord {
    const botAuth = input.botAuthorization;
    const requestedId = input.id;
    const resolvedId = this.liveId(requestedId);
    if (botAuth) {
      validateBotMutationAuth(botAuth);
      if (resolvedId !== requestedId || resolvedId !== botAuth.artifactId) {
        throw new LibraryAuthorizationError(
          'foreign-destination',
          `Refused Bot Library update: artifact "${requestedId}" does not match authorized artifact "${botAuth.artifactId}".`,
        );
      }
    }
    input = { ...input, id: resolvedId };
    const existing = this.store.stmt('SELECT * FROM artifacts WHERE id = ?').get(input.id) as
      | ArtifactRow
      | undefined;
    if (!existing) {
      if (botAuth) {
        throw new LibraryAuthorizationError(
          'foreign-destination',
          `Refused Bot Library update: artifact "${input.id}" does not exist.`,
        );
      }
      throw new Error('Artifact not found.');
    }
    if (botAuth) {
      if (existing.project_id !== null) {
        throw new LibraryAuthorizationError(
          'foreign-destination',
          `Refused Bot Library update: artifact "${existing.id}" belongs to a Project.`,
        );
      }
      assertBotOwnershipMatch(
        existing.id,
        existing.author_kind,
        this.readBotOwnership(existing.id),
        botAuth.commitmentId,
        'update',
      );
      if (botAuth.writeKey === undefined && existing.archived === 1) {
        throw new LibraryAuthorizationError(
          'foreign-destination',
          `Refused Bot Library update: artifact "${existing.id}" is archived.`,
        );
      }
    }

    const versionBotDestination: BotArtifactDestination | undefined = botAuth
      ? {
          kind: 'version',
          artifactId: botAuth.artifactId,
          expectedVersion: botAuth.expectedVersion ?? existing.current_version,
          ...(botAuth.commitmentId !== undefined ? { commitmentId: botAuth.commitmentId } : {}),
          ...(botAuth.writeKey !== undefined ? { writeKey: botAuth.writeKey } : {}),
        }
      : undefined;
    const botFingerprintOverride: BotFingerprintOverride | undefined = botAuth
      ? {
          expectedVersion: botAuth.expectedVersion ?? null,
          title: input.title ?? null,
        }
      : undefined;

    if (input.restoreVersion !== undefined) {
      const target = this.store
        .stmt('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?')
        .get(input.id, input.restoreVersion) as ArtifactVersionRow | undefined;
      if (!target) throw new Error(`Version v${String(input.restoreVersion)} not found.`);
      const targetExt = versionExt(target, existing);
      const targetHash = target.content_hash;
      const restoredBytes = targetHash
        ? versionExtCandidates(target, existing).reduce<Buffer | null>(
            (found, candidateExt) => found ?? this.objects.readBytes(targetHash, candidateExt),
            null,
          )
        : null;
      return this.saveArtifactInternal(
        {
          id: existing.id,
          title: input.title ?? existing.title,
          kind: existing.kind,
          mimeType: target.mime_type,
          ext: targetExt,
          authorKind: botAuth ? 'agent' : 'user',
          note: `Restored from v${String(target.version)}`,
          ...(restoredBytes !== null ? { content: restoredBytes } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(versionBotDestination ? { botDestination: versionBotDestination } : {}),
        },
        undefined,
        false,
        botFingerprintOverride,
      );
    }

    if (input.content !== undefined) {
      if (input.baseVersion !== undefined && input.baseVersion !== existing.current_version) {
        throw new Error('This artifact changed after you opened it.');
      }
      return this.saveArtifactInternal(
        {
          id: existing.id,
          title: input.title ?? existing.title,
          kind: existing.kind,
          content: input.content,
          mimeType: existing.mime_type,
          ext: existing.ext,
          authorKind: botAuth ? 'agent' : 'user',
          note: input.note ?? 'Edited in Library',
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(versionBotDestination ? { botDestination: versionBotDestination } : {}),
        },
        undefined,
        false,
        botFingerprintOverride,
      );
    }

    const now = Date.now();
    const metaWriteFingerprint =
      botAuth?.writeKey !== undefined
        ? botMetadataUpdateFingerprint({
            artifactId: botAuth.artifactId,
            expectedVersion: botAuth.expectedVersion ?? null,
            title: input.title,
            tags: input.tags,
            pinned: input.pinned,
            archived: input.archived,
          })
        : undefined;
    const updated = this.tx(() => {
      const current = this.store.stmt('SELECT * FROM artifacts WHERE id = ?').get(existing.id) as
        | ArtifactRow
        | undefined;
      if (!current) throw new Error('Artifact not found.');
      if (botAuth) {
        if (botAuth.writeKey !== undefined) {
          const recorded = parseJson<RecordedBotWrite | undefined>(
            this.metaValue(`${BOT_WRITE_PREFIX}${botAuth.writeKey}`),
            undefined,
          );
          if (recorded) {
            if (
              recorded.artifactId !== botAuth.artifactId ||
              recorded.fingerprint !== metaWriteFingerprint
            ) {
              throw new LibraryAuthorizationError(
                'conflict',
                `Refused Bot Library update: writeKey "${botAuth.writeKey}" was already committed for a different write.`,
              );
            }
            const versionRow = this.store
              .stmt('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?')
              .get(recorded.artifactId, recorded.version) as ArtifactVersionRow | undefined;
            if (!versionRow) {
              throw new LibraryAuthorizationError(
                'stale-version',
                `Refused Bot Library retry: committed artifact "${recorded.artifactId}" version ${String(recorded.version)} no longer exists.`,
              );
            }
            return {
              artifact: rowToArtifact(projectVersionRow(current, versionRow)),
              replayed: true,
            };
          }
        }
        assertBotOwnershipMatch(
          current.id,
          current.author_kind,
          this.readBotOwnership(current.id),
          botAuth.commitmentId,
          'update',
        );
        if (current.project_id !== null || current.archived === 1) {
          throw new LibraryAuthorizationError(
            'foreign-destination',
            `Refused Bot Library update: artifact "${current.id}" is not writable by Bot.`,
          );
        }
        if (
          botAuth.expectedVersion !== undefined &&
          current.current_version !== botAuth.expectedVersion
        ) {
          throw new LibraryAuthorizationError(
            'stale-version',
            `Refused Bot Library update: artifact "${current.id}" is at version ${String(current.current_version)}, expected ${String(botAuth.expectedVersion)}.`,
          );
        }
      }
      const nextTitle =
        input.title !== undefined ? input.title.trim().slice(0, 160) : current.title;
      const nextTags =
        input.tags !== undefined
          ? normalizeTags(input.tags)
          : parseJson<string[]>(current.tags_json, []);
      const flags = artifactFlags(current.author_kind, nextTags);
      const nextPinned = input.pinned !== undefined ? (input.pinned ? 1 : 0) : current.pinned;
      const nextArchived =
        input.archived !== undefined ? (input.archived ? 1 : 0) : current.archived;
      this.store
        .stmt(
          `UPDATE artifacts SET title = ?, tags_json = ?, is_upload = ?, is_project_file = ?, pinned = ?, archived = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          nextTitle || current.title,
          JSON.stringify(nextTags),
          flags.isUpload,
          flags.isProjectFile,
          nextPinned,
          nextArchived,
          now,
          current.id,
        );
      if (input.tags !== undefined) this.syncArtifactTags(current.id, nextTags);
      const row = this.store
        .stmt('SELECT * FROM artifacts WHERE id = ?')
        .get(current.id) as unknown as ArtifactRow;
      this.syncArtifactFts(row);
      const artifact = rowToArtifact(row);
      if (botAuth?.writeKey !== undefined && metaWriteFingerprint !== undefined) {
        const receipt: RecordedBotWrite = {
          artifactId: artifact.id,
          version: artifact.currentVersion,
          contentHash: artifact.contentHash ?? null,
          fingerprint: metaWriteFingerprint,
        };
        this.setMetaKey(`${BOT_WRITE_PREFIX}${botAuth.writeKey}`, JSON.stringify(receipt));
      }
      return { artifact, replayed: false };
    });
    if (existing.source_path) {
      this.verifiedCaptures.delete(
        captureFileKey(existing.source_path, existing.project_id ?? undefined),
      );
      this.verifiedCaptures.delete(captureFileKey(existing.source_path));
    }
    if (!updated.replayed) this.notifyChanged();
    return updated.artifact;
  }

  deleteArtifact(id: string, botAuthorization?: BotArtifactMutationAuth): boolean {
    if (botAuthorization) {
      validateBotMutationAuth(botAuthorization);
    }
    const deleted = this.tx(() => {
      if (botAuthorization) {
        const resolvedId = this.liveId(id);
        if (resolvedId !== id || resolvedId !== botAuthorization.artifactId) {
          throw new LibraryAuthorizationError(
            'foreign-destination',
            `Refused Bot Library delete: artifact "${id}" does not match authorized artifact "${botAuthorization.artifactId}".`,
          );
        }
      }
      const row = this.store
        .stmt(
          'SELECT source_path, project_id, design_link_json, current_version, archived, author_kind FROM artifacts WHERE id = ?',
        )
        .get(id) as DeleteArtifactRow | undefined;
      if (botAuthorization) {
        if (!row) {
          throw new LibraryAuthorizationError(
            'foreign-destination',
            `Refused Bot Library delete: artifact "${id}" does not exist.`,
          );
        }
        if (row.project_id !== null) {
          throw new LibraryAuthorizationError(
            'foreign-destination',
            `Refused Bot Library delete: artifact "${id}" belongs to a Project.`,
          );
        }
        if (row.archived === 1) {
          throw new LibraryAuthorizationError(
            'foreign-destination',
            `Refused Bot Library delete: artifact "${id}" is archived.`,
          );
        }
        assertBotOwnershipMatch(
          id,
          row.author_kind,
          this.readBotOwnership(id),
          botAuthorization.commitmentId,
          'delete',
        );
        if (
          botAuthorization.expectedVersion !== undefined &&
          row.current_version !== botAuthorization.expectedVersion
        ) {
          throw new LibraryAuthorizationError(
            'stale-version',
            `Refused Bot Library delete: artifact "${id}" is at version ${String(row.current_version)}, expected ${String(botAuthorization.expectedVersion)}.`,
          );
        }
      }
      const projectId = row?.project_id ?? undefined;
      if (row?.source_path) {
        const key = captureFileKey(row.source_path, projectId);
        this.setMetaKey(key, 'deleted');
        this.verifiedCaptures.delete(key);
        this.verifiedCaptures.delete(captureFileKey(row.source_path));
      }
      const sourceKeys = this.store
        .stmt('SELECT key FROM library_meta WHERE key GLOB ? AND value = ?')
        .all(`${PROJECT_SOURCE_PREFIX}*`, id) as unknown as { key: string }[];
      if (sourceKeys.length) {
        const deleteSource = this.store.stmt('DELETE FROM library_meta WHERE key = ?');
        for (const { key } of sourceKeys) {
          const sourcePath = key.slice(PROJECT_SOURCE_PREFIX.length);
          const capKey = captureFileKey(sourcePath, projectId);
          this.setMetaKey(capKey, 'deleted');
          this.verifiedCaptures.delete(capKey);
          this.verifiedCaptures.delete(captureFileKey(sourcePath));
          deleteSource.run(key);
          this.metaCache.set(key, null);
        }
      }
      if (row?.design_link_json) {
        const link = parseJson<ArtifactDesignLink | undefined>(row.design_link_json, undefined);
        if (link) this.setMetaKey(`backfill:canvas:${link.canvasId}:${link.frameId}`, 'deleted');
      }
      const ownershipKey = `${BOT_ARTIFACT_PREFIX}${id}`;
      this.store.stmt('DELETE FROM library_meta WHERE key = ?').run(ownershipKey);
      this.metaCache.set(ownershipKey, null);
      this.store.stmt('DELETE FROM artifact_tags WHERE artifact_id = ?').run(id);
      const info = this.store.stmt('DELETE FROM artifacts WHERE id = ?').run(id);
      if (this.store.hasFts5) {
        this.store.stmt('DELETE FROM artifacts_fts WHERE artifact_id = ?').run(id);
      }
      return Number(info.changes) > 0;
    });
    if (deleted) this.notifyChanged();
    return deleted;
  }

  listArtifactTags(opts?: {
    projectId?: string;
    includeArchived?: boolean;
    limit?: number;
  }): ArtifactTagCount[] {
    const limit = Math.min(Math.max(opts?.limit ?? 50, 1), 200);
    const clauses = [`NOT ${TEAM_FILE_SQL}`];
    const params: (string | number)[] = [];
    if (!opts?.includeArchived) clauses.push('a.archived = 0');
    if (opts?.projectId === UNASSIGNED_PROJECT_FILTER) {
      clauses.push('a.project_id IS NULL');
    } else if (opts?.projectId) {
      clauses.push('a.project_id = ?');
      params.push(opts.projectId);
    }
    const rows = this.store
      .stmt(
        `SELECT MIN(t.tag) AS tag, COUNT(*) AS count
         FROM artifact_tags t
         INNER JOIN artifacts a ON a.id = t.artifact_id
         WHERE ${clauses.join(' AND ')}
         GROUP BY t.tag_lower
         ORDER BY count DESC, t.tag_lower ASC
         LIMIT ?`,
      )
      .all(...params, limit) as unknown as { tag: string; count: number }[];
    return rows.map((row) => ({ tag: row.tag, count: row.count }));
  }

  /** Every project with files to browse in the Library, the most recently updated first. */
  listArtifactProjects(): ArtifactProjectSummary[] {
    const groups = this.store
      .stmt(
        `SELECT a.project_id AS project_id, MAX(a.project_title) AS project_title, a.kind AS kind,
                a.is_upload AS is_upload, COUNT(*) AS count,
                MIN(a.created_at) AS created_at, MAX(a.updated_at) AS updated_at
         FROM artifacts a
         WHERE a.archived = 0 AND a.kind != 'change' AND NOT ${TEAM_FILE_SQL}
         GROUP BY a.project_id, a.kind, a.is_upload`,
      )
      .all() as unknown as {
      project_id: string | null;
      project_title: string | null;
      kind: ArtifactKind;
      is_upload: number;
      count: number;
      created_at: number;
      updated_at: number;
    }[];
    // SQLite reads the bare columns beside a lone MAX() from the row that holds it.
    const covers = this.store
      .stmt(
        `SELECT a.project_id AS project_id, a.id AS id, a.current_version AS version, MAX(a.updated_at)
         FROM artifacts a
         WHERE a.archived = 0 AND a.kind = 'image' AND NOT ${UPLOAD_SQL}
           AND NOT ${TEAM_FILE_SQL}
         GROUP BY a.project_id`,
      )
      .all() as unknown as { project_id: string | null; id: string; version: number }[];

    const summaries = new Map<string | null, ArtifactProjectSummary>();
    for (const group of groups) {
      let summary = summaries.get(group.project_id);
      if (!summary) {
        summary = {
          ...(group.project_id ? { projectId: group.project_id } : {}),
          count: 0,
          kinds: {},
          createdAt: group.created_at,
          updatedAt: group.updated_at,
        };
        summaries.set(group.project_id, summary);
      }
      const listedKind = group.is_upload === 1 ? 'file' : group.kind;
      summary.kinds[listedKind] = (summary.kinds[listedKind] ?? 0) + group.count;
      if (group.is_upload === 0) summary.count += group.count;
      if (group.project_title) summary.projectTitle = group.project_title;
      summary.createdAt = Math.min(summary.createdAt, group.created_at);
      summary.updatedAt = Math.max(summary.updatedAt, group.updated_at);
    }
    for (const cover of covers) {
      const summary = summaries.get(cover.project_id);
      if (summary) summary.cover = { artifactId: cover.id, version: cover.version };
    }
    return [...summaries.values()]
      .filter((summary) => summary.count > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  searchArtifacts(input: SearchArtifactsInput = {}): ArtifactRecord[] {
    const limit = Math.min(Math.max(input.limit ?? 200, 1), MAX_SEARCH_ROWS);
    const baseClauses: string[] = [];
    const baseParams: (string | number)[] = [];

    const kind = input.uploads ? `CASE WHEN ${UPLOAD_SQL} THEN 'file' ELSE a.kind END` : 'a.kind';
    if (input.kind) {
      baseClauses.push(`${kind} = ?`);
      baseParams.push(input.kind);
    }
    if (input.excludeKind) {
      baseClauses.push(`${kind} != ?`);
      baseParams.push(input.excludeKind);
    }
    if (input.uploads === 'exclude') baseClauses.push(`NOT ${UPLOAD_SQL}`);
    if (input.teamFiles === false) baseClauses.push(`NOT ${TEAM_FILE_SQL}`);
    if (input.projectId === UNASSIGNED_PROJECT_FILTER) {
      baseClauses.push('a.project_id IS NULL');
    } else if (input.projectId) {
      baseClauses.push('a.project_id = ?');
      baseParams.push(input.projectId);
    }
    if (input.provider) {
      baseClauses.push('a.provider = ?');
      baseParams.push(input.provider);
    }
    const normalizedTag = input.tag?.trim().toLowerCase();
    if (normalizedTag) {
      baseClauses.push(
        'EXISTS (SELECT 1 FROM artifact_tags t WHERE t.artifact_id = a.id AND t.tag_lower = ?)',
      );
      baseParams.push(normalizedTag);
    }

    const sortBy: ArtifactSortBy = input.sortBy ?? 'recent';
    const orderBy =
      sortBy === 'oldest'
        ? 'a.pinned DESC, a.created_at ASC, a.id ASC'
        : sortBy === 'name'
          ? 'a.pinned DESC, a.title COLLATE NOCASE ASC, a.updated_at DESC'
          : sortBy === 'size'
            ? 'a.pinned DESC, a.size_bytes DESC, a.updated_at DESC'
            : 'a.pinned DESC, a.updated_at DESC, a.id ASC';

    const queryText = input.query?.trim() ?? '';
    const ftsExpr = queryText && this.store.hasFts5 ? buildFtsQuery(queryText) : null;

    const querySlice = (archivedFlag: 0 | 1): ArtifactRecord[] => {
      const clauses = [...baseClauses, 'a.archived = ?'];
      const params = [...baseParams, archivedFlag];

      if (ftsExpr) {
        const where = `AND ${clauses.join(' AND ')}`;
        const rows = this.store
          .stmt(
            `SELECT a.* FROM artifacts a
             INNER JOIN artifacts_fts f ON f.artifact_id = a.id
             WHERE artifacts_fts MATCH ? ${where}
             ORDER BY ${orderBy}
             LIMIT ?`,
          )
          .all(ftsExpr, ...params, limit) as unknown as ArtifactRow[];
        if (rows.length > 0) return rows.map(rowToArtifact);
      }

      if (queryText) {
        const like = `%${queryText.toLowerCase()}%`;
        clauses.push(
          "(LOWER(a.title) LIKE ? OR LOWER(a.preview_text) LIKE ? OR LOWER(a.tags_json) LIKE ? OR LOWER(COALESCE(a.project_title, '')) LIKE ? OR LOWER(COALESCE(a.thread_title, '')) LIKE ? OR LOWER(COALESCE(a.model_id, '')) LIKE ?)",
        );
        params.push(like, like, like, like, like, like);
      }

      const where = `WHERE ${clauses.join(' AND ')}`;
      const rows = this.store
        .stmt(
          `SELECT a.* FROM artifacts a ${where}
           ORDER BY ${orderBy}
           LIMIT ?`,
        )
        .all(...params, limit) as unknown as ArtifactRow[];
      return rows.map(rowToArtifact);
    };

    const active = querySlice(0);
    if (!input.includeArchived) return active;
    // Query archived items separately so newer active items cannot crowd out archived matches.
    const archived = querySlice(1);
    return [...active, ...archived].sort((a, b) => {
      const pinDiff = Number(b.pinned) - Number(a.pinned);
      if (pinDiff !== 0) return pinDiff;
      if (sortBy === 'oldest') return a.createdAt - b.createdAt;
      if (sortBy === 'name') {
        return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      }
      if (sortBy === 'size') return b.sizeBytes - a.sizeBytes || b.updatedAt - a.updatedAt;
      return b.updatedAt - a.updatedAt;
    });
  }

  readArtifact(requestedId: string, version?: number): ArtifactContentResponse {
    const id = this.liveId(requestedId);
    const row = this.store.stmt('SELECT * FROM artifacts WHERE id = ?').get(id) as
      | ArtifactRow
      | undefined;
    if (!row) throw new Error('Artifact not found.');

    const versionRows = this.store
      .stmt('SELECT * FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC')
      .all(id) as unknown as ArtifactVersionRow[];
    const versions = versionRows.map(rowToVersion);

    const targetVersionNum = version ?? row.current_version;
    const targetVersionRow = versionRows.find((v) => v.version === targetVersionNum);
    if (version !== undefined && !targetVersionRow) {
      throw new Error(`"${row.title}" has no version ${String(version)}.`);
    }

    const hash = targetVersionRow ? targetVersionRow.content_hash : row.content_hash;
    const mimeType = targetVersionRow?.mime_type ?? row.mime_type;
    const ext = versionExt(targetVersionRow, row);
    const extCandidates = versionExtCandidates(targetVersionRow, row);
    const objectPath = hash
      ? extCandidates.reduce<string | null>(
          (found, candidateExt) => found ?? this.objects.resolvePath(hash, candidateExt),
          null,
        )
      : this.designSource(row, targetVersionRow);

    let content: string | undefined;
    let truncated = false;
    if (hash && isTextReadableArtifact(mimeType, ext)) {
      const buf = extCandidates.reduce<Buffer | null>(
        (found, candidateExt) => found ?? this.objects.readBytes(hash, candidateExt),
        null,
      );
      if (buf) {
        if (buf.byteLength > MAX_LIBRARY_TEXT_BYTES) {
          content = buf.subarray(0, MAX_LIBRARY_TEXT_BYTES).toString('utf8');
          truncated = true;
        } else {
          content = buf.toString('utf8');
        }
      }
    }

    return {
      artifact: rowToArtifact(row),
      version: targetVersionNum,
      versions,
      ...(content !== undefined ? { content } : {}),
      ...(objectPath ? { objectPath } : {}),
      ...(truncated ? { truncated } : {}),
    };
  }

  /** Whether this version still opens under this very id. A folded artifact's versions were renumbered. */
  hasExactVersion(id: string, version: number): boolean {
    return this.liveId(id) === id && this.resolveObjectFile(id, version) !== null;
  }

  resolveObjectFile(
    requestedId: string,
    version?: number,
  ): { path: string; mimeType: string; filename: string } | null {
    const id = this.liveId(requestedId);
    const row = this.store.stmt('SELECT * FROM artifacts WHERE id = ?').get(id) as
      | ArtifactRow
      | undefined;
    if (!row) return null;
    const targetRow =
      version !== undefined
        ? (this.store
            .stmt('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?')
            .get(id, version) as ArtifactVersionRow | undefined)
        : undefined;
    if (version !== undefined && !targetRow) return null;
    const hash = targetRow ? targetRow.content_hash : row.content_hash;
    if (!hash) return null;
    const ext = versionExt(targetRow, row);
    const filePath = versionExtCandidates(targetRow, row).reduce<string | null>(
      (found, candidateExt) => found ?? this.objects.resolvePath(hash, candidateExt),
      null,
    );
    if (!filePath) return null;
    return {
      path: filePath,
      mimeType: targetRow?.mime_type ?? row.mime_type,
      filename:
        row.title.replace(/[^a-zA-Z0-9._ -]/g, '_') +
        (ext && !row.title.toLowerCase().endsWith(ext) ? ext : ''),
    };
  }

  /**
   * Resolves exact Library artifact versions into concrete local files for turn delivery.
   * Never silently substitutes a different version when an exact version is requested.
   */
  resolveAttachmentsForTurn(refs: readonly LibraryAttachmentRef[]): TurnAttachmentResolution {
    const resolved: ResolvedTurnAttachment[] = [];
    const missing: Extract<LibraryAttachmentCheckResult, { ok: false }>[] = [];
    const seen = new Set<string>();

    for (const ref of refs) {
      const id = this.liveId(ref.artifactId);
      const dedupeKey = `${id}@${String(ref.version ?? 'current')}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const row = this.store.stmt('SELECT * FROM artifacts WHERE id = ?').get(id) as
        | ArtifactRow
        | undefined;
      if (!row) {
        missing.push({
          artifactId: ref.artifactId,
          ...(ref.version !== undefined ? { version: ref.version } : {}),
          ok: false,
          reason: 'not_found',
          message: `"${ref.title ?? ref.artifactId}" was removed from Library.`,
        });
        continue;
      }

      const targetVersion = ref.version ?? row.current_version;
      const versionRow = this.store
        .stmt('SELECT * FROM artifact_versions WHERE artifact_id = ? AND version = ?')
        .get(id, targetVersion) as ArtifactVersionRow | undefined;
      if (ref.version !== undefined && !versionRow) {
        missing.push({
          artifactId: ref.artifactId,
          version: ref.version,
          title: row.title,
          ok: false,
          reason: 'version_not_found',
          message: `"${row.title}" v${String(ref.version)} is no longer available in Library.`,
        });
        continue;
      }

      const hash = versionRow?.content_hash ?? row.content_hash;
      const isFolder = !hash;
      const mimeType = isFolder ? FOLDER_MIME : (versionRow?.mime_type ?? row.mime_type);
      const ext = isFolder ? '' : versionExt(versionRow, row);
      const filePath = hash
        ? versionExtCandidates(versionRow, row).reduce<string | null>(
            (found, candidateExt) => found ?? this.objects.resolvePath(hash, candidateExt),
            null,
          )
        : this.designSource(row, versionRow);

      if (!filePath || !existsSync(filePath)) {
        missing.push({
          artifactId: ref.artifactId,
          version: targetVersion,
          title: row.title,
          ok: false,
          reason: 'file_missing',
          message: `The file for "${row.title}" (v${String(targetVersion)}) is missing from Library storage.`,
        });
        continue;
      }

      const safeBase = row.title.replace(/[^a-zA-Z0-9._ -]/g, '_').trim() || 'attachment';
      const filename =
        ext && !safeBase.toLowerCase().endsWith(ext.toLowerCase()) ? `${safeBase}${ext}` : safeBase;
      const sizeBytes = versionRow?.size_bytes ?? row.size_bytes;
      const isImage = row.kind === 'image' || mimeType.startsWith('image/');

      resolved.push({
        artifactId: row.id,
        version: targetVersion,
        title: row.title,
        filename,
        path: filePath,
        mimeType,
        isFolder,
        kind: row.kind,
        sizeBytes,
        isImage,
      });
    }

    return { resolved, missing };
  }

  /** Checks whether each Library attachment ref resolves cleanly on disk. */
  checkAttachments(refs: readonly LibraryAttachmentRef[]): LibraryAttachmentCheckResult[] {
    const { resolved, missing } = this.resolveAttachmentsForTurn(refs);
    const byKey = new Map<string, LibraryAttachmentCheckResult>();
    for (const item of resolved) {
      byKey.set(`${item.artifactId}@${String(item.version)}`, {
        artifactId: item.artifactId,
        version: item.version,
        title: item.title,
        filename: item.filename,
        mimeType: item.mimeType,
        sizeBytes: item.sizeBytes,
        kind: item.kind,
        ok: true,
      });
    }
    for (const item of missing) {
      byKey.set(`${this.liveId(item.artifactId)}@${String(item.version ?? 'current')}`, item);
    }
    return refs.map((ref) => {
      const liveId = this.liveId(ref.artifactId);
      const exact =
        byKey.get(`${liveId}@${String(ref.version ?? 'current')}`) ??
        resolved.find((item) => item.artifactId === liveId);
      if (exact && 'ok' in exact) return exact;
      if (exact) {
        return {
          artifactId: exact.artifactId,
          version: exact.version,
          title: exact.title,
          filename: exact.filename,
          mimeType: exact.mimeType,
          sizeBytes: exact.sizeBytes,
          kind: exact.kind,
          ok: true,
        };
      }
      return {
        artifactId: ref.artifactId,
        ...(ref.version !== undefined ? { version: ref.version } : {}),
        ok: false,
        reason: 'not_found',
        message: `"${ref.title ?? ref.artifactId}" was not found in Library.`,
      };
    });
  }

  private syncArtifactFts(row: ArtifactRow): void {
    if (!this.store.hasFts5) return;
    this.store.stmt('DELETE FROM artifacts_fts WHERE artifact_id = ?').run(row.id);
    const tags = parseJson<string[]>(row.tags_json, []).join(' ');
    this.store
      .stmt(
        `INSERT INTO artifacts_fts (artifact_id, title, preview_text, tags_text, project_title, thread_title)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.title,
        row.preview_text,
        tags,
        row.project_title ?? '',
        row.thread_title ?? '',
      );
  }

  // ── Memory header & import ──

  previewHeader(opts?: {
    provider?: ProviderKind;
    projectId?: string;
    workspaceKey?: string;
    teammate?: boolean;
  }): MemoryHeaderPreview {
    return buildMemoryHeader({
      profile: this.getProfile(),
      memories: this.memory.list('active'),
      provider: opts?.provider,
      projectId: opts?.projectId,
      workspaceKey: workspaceKeyOf(opts?.workspaceKey) ?? undefined,
      teammate: opts?.teammate,
    });
  }

  scanImportSources() {
    return scanMemoryImportSources(this.memory.importedHashes());
  }

  runLocalImport(sourcePaths: readonly string[]): {
    importedCount: number;
    skippedDuplicateCount: number;
    replacedCount: number;
  } {
    const byPath = new Map(discoverImportCandidates().map((c) => [resolve(c.path), c]));
    const items = [];
    for (const rawPath of sourcePaths) {
      const candidate = byPath.get(resolve(rawPath));
      if (!candidate) continue;
      let content: string;
      let sizeBytes: number;
      try {
        const stat = statSync(candidate.path);
        if (!stat.isFile() || stat.size === 0) continue;
        sizeBytes = stat.size;
        content = readFileSync(candidate.path, 'utf8');
      } catch {
        // The file went away between the scan and the import.
        continue;
      }
      const extracted = extractMemoryItemsFromSource(
        {
          ...candidate,
          id: candidate.path,
          sizeBytes,
          estimatedItems: 0,
          alreadyImported: false,
        },
        content,
      );
      for (const item of extracted) items.push({ ...item, sourceKind: 'import' as const });
    }

    const result = this.memory.rememberMany(items);
    if (result.importedCount > 0) this.updateProfile({ importCompletedAt: Date.now() });
    return result;
  }

  // ── Snapshot ──

  snapshot(opts?: {
    provider?: ProviderKind;
    projectId?: string;
    workspaceKey?: string;
  }): LibrarySnapshot {
    const isDefault = !opts?.provider && !opts?.projectId && !opts?.workspaceKey;
    if (isDefault && this.cachedDefaultSnapshot) {
      return this.cachedDefaultSnapshot;
    }
    const profile = this.getProfile();
    const personalReads = this.memory.personalReads(50);
    const memoryTidy = this.tidy.state();
    const memoryLearning = this.learning.state();
    const memorySuggestions = this.learning.suggestions.offered();
    // Compute header preview from all active memories before slicing snapshot lists.
    const activeMemories = this.memory.list('active');
    const headerPreview = buildMemoryHeader({
      profile,
      memories: activeMemories,
      provider: opts?.provider,
      projectId: opts?.projectId,
      workspaceKey: workspaceKeyOf(opts?.workspaceKey) ?? undefined,
    });

    const fixedBytes = Buffer.byteLength(
      JSON.stringify({ profile, personalReads, headerPreview, memoryTidy, memorySuggestions }),
      'utf8',
    );
    const remainingBudget = Math.max(256 * 1024, SNAPSHOT_TOTAL_BUDGET_BYTES - fixedBytes);
    const memoryBudget = Math.min(SNAPSHOT_MEMORY_BUDGET_BYTES, Math.floor(remainingBudget * 0.55));

    const allMemories = this.memory.listForSnapshot(SNAPSHOT_MEMORY_LIMIT);
    const memories = [];
    let memoryBytes = 0;
    for (const entry of allMemories) {
      if (memories.length >= SNAPSHOT_MEMORY_LIMIT) break;
      const bounded =
        entry.sourceQuote && entry.sourceQuote.length > SNAPSHOT_QUOTE_MAX_CHARS
          ? { ...entry, sourceQuote: entry.sourceQuote.slice(0, SNAPSHOT_QUOTE_MAX_CHARS) }
          : entry;
      const entryBytes = estimateMemoryBytes(bounded);
      if (memories.length > 0 && memoryBytes + entryBytes > memoryBudget) break;
      memories.push(bounded);
      memoryBytes += entryBytes;
    }

    const artifactBudget = Math.min(
      SNAPSHOT_ARTIFACT_BUDGET_BYTES,
      Math.max(128 * 1024, remainingBudget - memoryBytes),
    );
    const activeFileRows = this.store
      .stmt(
        `SELECT * FROM artifacts WHERE archived = 0 AND kind != 'change' AND NOT ${TEAM_FILE_SQL} ORDER BY pinned DESC, updated_at DESC, id LIMIT ?`,
      )
      .all(SNAPSHOT_ARTIFACT_LIMIT) as unknown as ArtifactRow[];
    const activeChangeRows = this.store
      .stmt(
        "SELECT * FROM artifacts WHERE archived = 0 AND kind = 'change' ORDER BY pinned DESC, updated_at DESC, id LIMIT ?",
      )
      .all(SNAPSHOT_ARTIFACT_LIMIT) as unknown as ArtifactRow[];
    const artifacts: ArtifactRecord[] = [];
    let artifactBytes = 0;
    const appendRow = (row: ArtifactRow, byteCeiling: number): boolean => {
      if (artifacts.length >= SNAPSHOT_ARTIFACT_LIMIT) return false;
      const record = rowToArtifact(row);
      if (record.previewText.length > SNAPSHOT_PREVIEW_MAX_CHARS) {
        record.previewText = record.previewText.slice(0, SNAPSHOT_PREVIEW_MAX_CHARS);
      }
      const entryBytes = estimateArtifactBytes(record);
      if (artifacts.length > 0 && artifactBytes + entryBytes > byteCeiling) return false;
      artifacts.push(record);
      artifactBytes += entryBytes;
      return true;
    };

    // Reserve capacity so active files (default Artifacts tab) and active changes
    // cannot crowd each other out; archived items only fill leftover capacity.
    const reserveForChanges =
      activeChangeRows.length > 0
        ? Math.min(activeChangeRows.length, Math.floor(SNAPSHOT_ARTIFACT_LIMIT / 4))
        : 0;
    const fileLimit = SNAPSHOT_ARTIFACT_LIMIT - reserveForChanges;
    const fileByteCeiling =
      reserveForChanges > 0
        ? Math.max(128 * 1024, Math.floor(artifactBudget * 0.75))
        : artifactBudget;

    let fileIdx = 0;
    while (fileIdx < activeFileRows.length && artifacts.length < fileLimit) {
      if (!appendRow(activeFileRows[fileIdx], fileByteCeiling)) break;
      fileIdx += 1;
    }
    let changeIdx = 0;
    while (changeIdx < activeChangeRows.length && artifacts.length < SNAPSHOT_ARTIFACT_LIMIT) {
      if (!appendRow(activeChangeRows[changeIdx], artifactBudget)) break;
      changeIdx += 1;
    }
    while (fileIdx < activeFileRows.length && artifacts.length < SNAPSHOT_ARTIFACT_LIMIT) {
      if (!appendRow(activeFileRows[fileIdx], artifactBudget)) break;
      fileIdx += 1;
    }
    if (artifacts.length < SNAPSHOT_ARTIFACT_LIMIT && artifactBytes < artifactBudget) {
      const archivedRows = this.store
        .stmt(
          `SELECT * FROM artifacts WHERE archived = 1 AND NOT ${TEAM_FILE_SQL} ORDER BY pinned DESC, updated_at DESC, id LIMIT ?`,
        )
        .all(SNAPSHOT_ARTIFACT_LIMIT - artifacts.length) as unknown as ArtifactRow[];
      for (const row of archivedRows) {
        if (!appendRow(row, artifactBudget)) break;
      }
    }

    const artifactCountRows = this.store
      .stmt(
        `SELECT CASE WHEN kind = 'change' THEN 1 ELSE 0 END AS is_change, archived, COUNT(*) AS count FROM artifacts WHERE NOT ${TEAM_FILE_SQL} GROUP BY is_change, archived`,
      )
      .all() as unknown as { is_change: number; archived: number; count: number }[];
    let activeFiles = 0;
    let archivedFiles = 0;
    let activeChanges = 0;
    let archivedChanges = 0;
    for (const row of artifactCountRows) {
      const n = row.count;
      if (row.is_change === 1) {
        if (row.archived === 1) archivedChanges += n;
        else activeChanges += n;
      } else if (row.archived === 1) {
        archivedFiles += n;
      } else {
        activeFiles += n;
      }
    }
    const memoryCounts = this.memory.counts();
    const artifactTags = this.listArtifactTags({ limit: 40 });

    const result: LibrarySnapshot = {
      artifacts,
      memories,
      personalReads,
      profile,
      headerPreview,
      memoryTidy,
      memoryLearning,
      memorySuggestions,
      artifactTags,
      artifactProjects: this.listArtifactProjects(),
      counts: {
        activeFiles,
        archivedFiles,
        activeChanges,
        archivedChanges,
        activeMemories: memoryCounts.active,
        retiredMemories: memoryCounts.retired,
      },
    };
    if (isDefault) this.cachedDefaultSnapshot = result;
    return result;
  }

  listMemorySyncDigests(): MemorySyncDigest[] {
    return listMemorySyncDigests(this.store);
  }

  readMemorySyncRows(ids: readonly string[]): (Record<string, unknown> & { id: string; updated_at: number })[] {
    return readMemorySyncRows(this.store, ids);
  }

  upsertSyncedMemories(rows: readonly Record<string, unknown>[]): number {
    const written = upsertSyncedMemories(this.store, rows);
    if (written > 0) {
      this.cachedDefaultSnapshot = null;
      this.notifyChanged({ skipAutoTidy: true });
    }
    return written;
  }

  listArtifactSyncDigests(): ArtifactSyncDigest[] {
    return listArtifactSyncDigests(this.store);
  }

  readArtifactSyncBundles(ids: readonly string[]): ArtifactSyncBundle[] {
    return readArtifactSyncBundles(this.store, ids);
  }

  upsertSyncedArtifacts(
    bundles: readonly {
      artifact: Record<string, unknown>;
      tags: readonly Record<string, unknown>[];
      versions: readonly Record<string, unknown>[];
    }[],
  ): number {
    const written = upsertSyncedArtifacts(this.store, bundles);
    if (written > 0) {
      this.cachedDefaultSnapshot = null;
      this.notifyChanged({ skipAutoTidy: true });
    }
    return written;
  }

  hasSyncedObject(hash: string): boolean {
    return hasSyncedObject(join(this.rootDir, 'objects'), hash);
  }

  readSyncedObject(hash: string): Buffer | undefined {
    return readSyncedObject(join(this.rootDir, 'objects'), hash);
  }

  writeSyncedObject(hash: string, data: Buffer): void {
    writeSyncedObject(join(this.rootDir, 'objects'), hash, data);
  }

  close(): void {
    this.closed = true;
    this.learning.interrupt();
    this.store.close();
  }
}

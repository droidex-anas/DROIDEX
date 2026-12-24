import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createSdkMcpServer } from '@factory/droid-sdk/node';
import { z } from 'zod';
import type { ProviderKind } from '@droidex/protocol';
import { workspaceKeyOf } from './LibraryMemory.js';
import type { LibraryService } from './LibraryService.js';
import { MAX_ARTIFACT_FILE_BYTES } from './libraryCapture.js';
import { LIBRARY_MCP_SERVER_NAME } from './libraryMcpPolicy.js';
import { isTidySession } from './memoryTidy.js';

interface LibrarySessionContextLookup {
  cwd?: string;
  title?: string;
  provider?: ProviderKind;
  modelId?: string;
  projectId?: string;
  projectTitle?: string;
}

function agentLabel(sessionTitle: string | undefined): string {
  return sessionTitle ? `Agent in "${sessionTitle}"` : 'Agent';
}

function jsonReply(value: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  };
}

// macOS <sys/fcntl.h> O_NOFOLLOW_ANY: atomically rejects symlinks in any path
// component during open(). Must not be combined with O_NOFOLLOW (returns EINVAL).
const DARWIN_O_NOFOLLOW_ANY = 0x20000000;

function realOrResolved(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    const trailing: string[] = [];
    let cursor = abs;
    for (;;) {
      const parent = dirname(cursor);
      if (parent === cursor) return abs;
      trailing.unshift(basename(cursor));
      cursor = parent;
      try {
        return join(realpathSync(cursor), ...trailing);
      } catch {
        // Keep walking up to the nearest existing ancestor.
      }
    }
  }
}

function isWithinRoot(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function assertNoSymlinkSegments(targetPath: string, rootPath: string): void {
  const rel = relative(rootPath, targetPath);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('Access denied: artifact source path escaped allowed root.');
  }
  let cursor = rootPath;
  if (lstatSync(cursor).isSymbolicLink()) {
    throw new Error('Access denied: allowed root cannot be a symbolic link.');
  }
  if (!rel) return;
  for (const segment of rel.split(sep).filter(Boolean)) {
    cursor = join(cursor, segment);
    if (lstatSync(cursor).isSymbolicLink()) {
      throw new Error('Access denied: artifact source path traverses a symbolic link.');
    }
  }
}

function readBoundedFd(fd: number, expectedSize: number): Buffer {
  const initialCap = Math.min(Math.max(expectedSize, 4096), MAX_ARTIFACT_FILE_BYTES);
  const chunks: Buffer[] = [];
  let total = 0;
  let chunkSize = Math.min(64 * 1024, initialCap + 1);
  for (;;) {
    const remaining = MAX_ARTIFACT_FILE_BYTES - total + 1;
    const buf = Buffer.allocUnsafe(Math.min(chunkSize, remaining));
    const n = readSync(fd, buf, 0, buf.length, null);
    if (n === 0) break;
    total += n;
    if (total > MAX_ARTIFACT_FILE_BYTES) {
      throw new Error(
        `File exceeds the ${String(Math.round(MAX_ARTIFACT_FILE_BYTES / (1024 * 1024)))} MB Library artifact limit.`,
      );
    }
    chunks.push(buf.subarray(0, n));
    chunkSize = 64 * 1024;
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
}

/**
 * Validates that rawPath stays inside an allowed session root and, when bytes
 * are needed, opens and reads from a single symlink-hardened file descriptor
 * (O_NOFOLLOW_ANY on macOS, /proc/self/fd kernel path verification on Linux,
 * plus inode/segment checks) so parent-directory races cannot escape the root.
 */
export function resolveAndReadAllowedArtifactPath(
  rawPath: string,
  allowedRoots: readonly string[],
  readFileBytes: boolean,
): { sourcePath: string; bytes?: Buffer } {
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(rawPath)) {
    throw new Error('artifact_save path must be a local file path.');
  }
  const normalizedRoots = allowedRoots
    .map((root) => root.trim())
    .filter(Boolean)
    .map((root) => realOrResolved(root));
  if (normalizedRoots.length === 0) {
    throw new Error(
      'Cannot access files by path without a session workspace or DROIDEX_OUTPUTS folder. Pass content directly instead.',
    );
  }

  const absTarget = resolve(rawPath);
  if (!readFileBytes) {
    const resolvedTarget = realOrResolved(absTarget);
    if (!normalizedRoots.some((root) => isWithinRoot(resolvedTarget, root))) {
      throw new Error(
        'Access denied: artifact_save path must stay inside the session workspace or DROIDEX_OUTPUTS folder.',
      );
    }
    return { sourcePath: resolvedTarget };
  }

  let resolvedTarget: string;
  try {
    resolvedTarget = realpathSync(absTarget);
  } catch {
    throw new Error('Artifact source path does not exist or cannot be accessed.');
  }
  const matchedRoot = normalizedRoots.find((root) => isWithinRoot(resolvedTarget, root));
  if (!matchedRoot) {
    throw new Error(
      'Access denied: artifact_save path must stay inside the session workspace or DROIDEX_OUTPUTS folder.',
    );
  }

  const openFlags =
    process.platform === 'darwin'
      ? fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | DARWIN_O_NOFOLLOW_ANY
      : fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK;

  let fd: number;
  try {
    fd = openSync(resolvedTarget, openFlags);
  } catch {
    throw new Error('Access denied: artifact source path changed or could not be opened safely.');
  }

  try {
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile()) {
      throw new Error('Artifact source path must be a regular file.');
    }
    if (fdStat.size > MAX_ARTIFACT_FILE_BYTES) {
      throw new Error(
        `File exceeds the ${String(Math.round(MAX_ARTIFACT_FILE_BYTES / (1024 * 1024)))} MB Library artifact limit.`,
      );
    }

    if (process.platform === 'linux') {
      // On Linux, /proc/self/fd/<fd> resolves directly from the kernel struct file's
      // dentry, defeating parent-directory symlink swaps even if reverted after open().
      let fdPath: string;
      try {
        fdPath = readlinkSync(`/proc/self/fd/${String(fd)}`);
      } catch {
        throw new Error('Access denied: could not verify opened artifact descriptor path.');
      }
      if (fdPath.endsWith(' (deleted)') || !isWithinRoot(fdPath, matchedRoot)) {
        throw new Error('Access denied: opened artifact path escaped the allowed root.');
      }
    } else if (process.platform !== 'darwin') {
      assertNoSymlinkSegments(resolvedTarget, matchedRoot);
    }

    // Re-verify the opened descriptor's inode still resides inside the allowed root.
    let verifiedPath: string;
    let verifiedStat: ReturnType<typeof lstatSync>;
    try {
      verifiedPath = realpathSync(resolvedTarget);
      verifiedStat = lstatSync(verifiedPath);
    } catch {
      throw new Error('Access denied: artifact source path changed during validation.');
    }
    if (
      !isWithinRoot(verifiedPath, matchedRoot) ||
      verifiedStat.dev !== fdStat.dev ||
      verifiedStat.ino !== fdStat.ino
    ) {
      throw new Error('Access denied: artifact source path changed during validation.');
    }
    const bytes = readBoundedFd(fd, fdStat.size);
    return { sourcePath: verifiedPath, bytes };
  } finally {
    closeSync(fd);
  }
}

const memorySearchShape = {
  query: z.string().optional().describe('Keywords to search for.'),
  scope: z
    .enum(['profile', 'preference', 'workspace', 'team'])
    .optional()
    .describe('Optional scope filter.'),
  topic: z.string().optional().describe('Optional topic tag filter.'),
  personal: z
    .boolean()
    .optional()
    .describe('Set true only when personal user facts are genuinely needed for the task.'),
  reason: z
    .string()
    .optional()
    .describe('Required when personal=true: brief reason shown to the user in the access log.'),
  limit: z.number().int().min(1).max(8).optional(),
};
const memorySearchSchema = z.object(memorySearchShape);

const memoryGetShape = {
  id: z.string().min(8).describe('Memory entry id (or 8-char prefix from the header).'),
  reason: z.string().optional().describe('Required if the entry is marked personal.'),
};
const memoryGetSchema = z.object(memoryGetShape);

const memoryNoteShape = {
  text: z
    .string()
    .min(5)
    .max(300)
    .describe('Concise verified fact (exact command, path, gotcha, or architecture detail).'),
  evidence: z
    .string()
    .min(3)
    .max(300)
    .describe('How this fact was verified (file:line, command output, or observed behavior).'),
  scope: z.enum(['workspace', 'team']).default('workspace'),
  topics: z.array(z.string()).max(6).optional(),
};
const memoryNoteSchema = z.object(memoryNoteShape);

const memoryRememberShape = {
  scope: z
    .enum(['profile', 'preference', 'workspace', 'team'])
    .describe(
      'Where it applies. workspace: only this repository ("here", "in this repo", or about its code and commands). preference: every chat, everywhere. team: only inside a DROIDEX Project; anywhere else use workspace. profile: a fact about the user.',
    ),
  kind: z.enum(['rule', 'fact', 'profile']).default('rule'),
  text: z.string().min(5).max(300).describe('The rule or memory, concise and self-contained.'),
  when: z
    .string()
    .max(160)
    .optional()
    .describe('Optional condition describing when this rule applies.'),
  topics: z.array(z.string()).max(6).optional(),
  personal: z.boolean().optional(),
  quote: z
    .string()
    .min(3)
    .max(400)
    .describe("User's exact words or source file:line backing this memory."),
  replaces: z
    .string()
    .min(8)
    .optional()
    .describe('Id of the existing entry this one supersedes; that entry is retired.'),
  workspacePath: z
    .string()
    .optional()
    .describe(
      'Absolute path of the repository a workspace memory is about, only when it is not the folder this session runs in.',
    ),
};
const memoryRememberSchema = z.object(memoryRememberShape);

const memoryUpdateShape = {
  id: z.string().min(8).describe('Id (or 8-char prefix) of the entry to correct.'),
  text: z.string().min(5).max(300).optional().describe('The corrected text.'),
  when: z.string().max(160).optional().describe('The corrected condition.'),
  topics: z.array(z.string()).max(6).optional(),
  reason: z.string().min(3).max(300).describe('Why the entry is wrong or out of date.'),
};
const memoryUpdateSchema = z.object(memoryUpdateShape);

const memoryRetireShape = {
  id: z.string().min(8).describe('Id (or 8-char prefix) of the entry to retire.'),
  reason: z.string().min(3).max(300).describe('Why the entry no longer holds.'),
};
const memoryRetireSchema = z.object(memoryRetireShape);
const artifactSaveShape = {
  title: z.string().min(1).max(160).describe('Short human-readable artifact title.'),
  kind: z.enum(['doc', 'table', 'image', 'file', 'change']).optional(),
  content: z
    .string()
    .optional()
    .describe('Text/Markdown/CSV content to store directly (provide either content or path).'),
  path: z
    .string()
    .optional()
    .describe('Absolute path to an existing file on disk to capture into the Library.'),
  artifactId: z.string().optional().describe('Existing artifact id to append a new version to.'),
  tags: z.array(z.string()).max(10).optional(),
  note: z.string().max(200).optional().describe('Short note for this version.'),
};
const artifactSaveSchema = z.object(artifactSaveShape);

const artifactSearchShape = {
  query: z.string().optional(),
  kind: z.enum(['doc', 'table', 'image', 'design', 'file', 'change']).optional(),
  limit: z.number().int().min(1).max(20).optional(),
};
const artifactSearchSchema = z.object(artifactSearchShape);

const artifactReadShape = {
  id: z.string().min(4),
  version: z.number().int().min(1).optional(),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional(),
};
const artifactReadSchema = z.object(artifactReadShape);

export function createLibraryMcpServer(
  library: LibraryService,
  sessionRef: () => string | undefined,
  lookupSession: (appSessionId: string) => LibrarySessionContextLookup | undefined,
  clientRef?: string,
) {
  const tidying = isTidySession(clientRef);
  const refuseWhileTidying = () => {
    if (tidying) {
      throw new Error(
        'A tidy-up only corrects and retires memories. Use memory_update or memory_retire.',
      );
    }
  };
  const ctx = () => {
    const appSessionId = sessionRef();
    const info = appSessionId ? lookupSession(appSessionId) : undefined;
    const trimmedCwd = info?.cwd?.trim();
    const workspaceKey = trimmedCwd && trimmedCwd.length > 0 ? trimmedCwd : undefined;
    return {
      appSessionId,
      sessionTitle: info?.title,
      provider: info?.provider,
      modelId: info?.modelId,
      projectId: info?.projectId,
      projectTitle: info?.projectTitle,
      workspaceKey,
    };
  };

  return createSdkMcpServer({
    name: LIBRARY_MCP_SERVER_NAME,
    version: '1.0.0',
    tools: [
      {
        name: 'memory_search',
        description:
          'Search DROIDEX shared memory: preferences, and the rules, facts and team notes of the workspace and project this session is in. Returns up to 8 concise entries with their ids. Any word of the query may match, best matches first. Personal memories are excluded unless personal=true AND a clear reason is provided (all personal reads are logged for the user). If the user asks what you know about them and nothing comes back, say so and offer once to remember something.',
        inputSchema: memorySearchShape,
        handler: (raw) => {
          const args = memorySearchSchema.parse(raw);
          const info = ctx();
          const entries = library.memory.search({
            query: args.query,
            scope: args.scope,
            topic: args.topic,
            personal: args.personal,
            reason: args.reason,
            limit: args.limit,
            projectId: info.projectId,
            workspaceKey: info.workspaceKey,
            appSessionId: info.appSessionId,
            sessionTitle: info.sessionTitle,
            provider: info.provider,
          });
          return Promise.resolve(
            jsonReply({
              count: entries.length,
              entries: entries.map((e) => ({
                id: e.id,
                scope: e.scope,
                kind: e.kind,
                text: e.text,
                ...(e.whenCondition ? { when: e.whenCondition } : {}),
                topics: e.topics,
                personal: e.personal,
                ...(e.sourceQuote ? { evidence: e.sourceQuote } : {}),
              })),
            }),
          );
        },
      },
      {
        name: 'memory_get',
        description:
          'Read one DROIDEX memory entry by its full or prefix id. Personal memories require a non-empty reason.',
        inputSchema: memoryGetShape,
        handler: (raw) => {
          const args = memoryGetSchema.parse(raw);
          const info = ctx();
          const entry = library.memory.get(args.id, {
            reason: args.reason,
            appSessionId: info.appSessionId,
            sessionTitle: info.sessionTitle,
            provider: info.provider,
          });
          if (!entry) return Promise.resolve(jsonReply({ found: false }));
          return Promise.resolve(jsonReply({ found: true, entry }));
        },
      },
      {
        name: 'memory_note',
        description:
          'Record a reusable workspace or team fact you proved (<= 300 chars), with evidence, so future chats skip rediscovering it: the command that really runs the tests, a required variable, a gotcha. No need to ask first. Facts are never standing instructions.',
        inputSchema: memoryNoteShape,
        handler: (raw) => {
          refuseWhileTidying();
          const args = memoryNoteSchema.parse(raw);
          const info = ctx();
          if (library.memory.refusals.has('added', args.text, workspaceKeyOf(info.workspaceKey)))
            throw new Error('The user removed this memory. Save it only if they ask you to.');
          const { entry, duplicate } = library.memory.remember({
            scope: args.scope,
            kind: 'fact',
            text: args.text,
            topics: args.topics,
            workspaceKey: info.workspaceKey,
            projectId: info.projectId,
            projectTitle: info.projectTitle,
            sourceKind: 'agent',
            sourceLabel: agentLabel(info.sessionTitle),
            sourceSessionId: info.appSessionId,
            sourceQuote: args.evidence,
          });
          return Promise.resolve(jsonReply({ saved: true, id: entry.id, duplicate }));
        },
      },
      {
        name: 'memory_remember',
        description:
          'Save a standing user preference, workspace or team rule, or profile memory into DROIDEX shared memory. When the user asks you to remember something, call it right away: asking is their yes. When they only state a lasting preference or rule, ask first and call this on their yes. It is active at once and applies from the next session. Always quote the user; a file:line shows where a rule came from, not that they want it saved. Pass `replaces` when it supersedes an entry you can see; otherwise an opposing rule of the same scope is retired for you. The user sees every change and can undo it.',
        inputSchema: memoryRememberShape,
        handler: (raw) => {
          refuseWhileTidying();
          const args = memoryRememberSchema.parse(raw);
          const info = ctx();
          const { entry, duplicate, replaced } = library.memory.remember({
            scope: args.scope,
            kind: args.kind,
            text: args.text,
            whenCondition: args.when,
            topics: args.topics,
            personal: args.personal,
            workspaceKey: args.workspacePath ?? info.workspaceKey,
            projectId: info.projectId,
            projectTitle: info.projectTitle,
            sourceKind: 'agent',
            sourceLabel: agentLabel(info.sessionTitle),
            sourceSessionId: info.appSessionId,
            sourceQuote: args.quote,
            replacesId: args.replaces,
          });
          return Promise.resolve(
            jsonReply({
              saved: true,
              id: entry.id,
              duplicate,
              replaced: replaced
                ? replaced.personal
                  ? { id: replaced.id, personal: true }
                  : { id: replaced.id, text: replaced.text }
                : null,
            }),
          );
        },
      },
      {
        name: 'memory_update',
        description:
          'Correct a DROIDEX memory entry as soon as the user says it is wrong or has changed, rather than adding a second entry. You may also correct a fact you prove is out of date; only the user changes a rule. The old wording is retired and kept, so the user can undo the change.',
        inputSchema: memoryUpdateShape,
        handler: (raw) => {
          const args = memoryUpdateSchema.parse(raw);
          const info = ctx();
          if (tidying) library.tidy.requireTidyable(args.id);
          const { entry, duplicate } = library.memory.revise({
            id: args.id,
            text: args.text,
            whenCondition: args.when,
            topics: args.topics,
            reason: args.reason,
            sourceLabel: agentLabel(info.sessionTitle),
            sourceSessionId: info.appSessionId,
          });
          if (tidying) library.tidy.noteWrite();
          return Promise.resolve(jsonReply({ updated: !duplicate, id: entry.id, duplicate }));
        },
      },
      {
        name: 'memory_retire',
        description:
          'Take a DROIDEX memory entry out of use because it no longer holds. It stops reaching agents; the user can restore it.',
        inputSchema: memoryRetireShape,
        handler: (raw) => {
          const args = memoryRetireSchema.parse(raw);
          if (tidying) library.tidy.requireTidyable(args.id);
          const entry = library.memory.retire(args.id, {
            label: agentLabel(ctx().sessionTitle),
            reason: args.reason,
          });
          return Promise.resolve(jsonReply({ retired: true, id: entry.id }));
        },
      },
      {
        name: 'artifact_save',
        description:
          'Save or version a deliverable (markdown doc, table, image, file) into the DROIDEX Library. Re-saving with the same artifactId or path appends a new version.',
        inputSchema: artifactSaveShape,
        handler: (raw) => {
          const args = artifactSaveSchema.parse(raw);
          const rawPath = args.path?.trim();
          if (args.content === undefined && !rawPath) {
            throw new Error('Provide either content or path to save an artifact.');
          }
          const info = ctx();
          const sessionOutputsDir = info.appSessionId
            ? library.getSessionContext(info.appSessionId)?.outputsDir
            : undefined;
          const allowedRoots = [info.workspaceKey, sessionOutputsDir].filter(
            (root): root is string => Boolean(root?.trim()),
          );
          const validatedSource = rawPath
            ? resolveAndReadAllowedArtifactPath(rawPath, allowedRoots, args.content === undefined)
            : undefined;
          const artifact = library.saveArtifact({
            id: args.artifactId,
            title: args.title,
            kind: args.kind,
            content: args.content ?? validatedSource?.bytes,
            sourcePath: validatedSource?.sourcePath,
            authorKind: 'agent',
            appSessionId: info.appSessionId,
            provider: info.provider,
            modelId: info.modelId,
            projectId: info.projectId,
            projectTitle: info.projectTitle,
            threadTitle: info.sessionTitle,
            tags: args.tags,
            note: args.note,
          });
          return Promise.resolve(
            jsonReply({
              saved: true,
              id: artifact.id,
              version: artifact.currentVersion,
              title: artifact.title,
              kind: artifact.kind,
            }),
          );
        },
      },
      {
        name: 'artifact_search',
        description:
          'Search deliverables saved in the DROIDEX Library. Returns titles, kinds, versions, tags, and short snippets.',
        inputSchema: artifactSearchShape,
        handler: (raw) => {
          const args = artifactSearchSchema.parse(raw);
          const artifacts = library.searchArtifacts({
            query: args.query,
            kind: args.kind,
            limit: args.limit ?? 12,
          });
          return Promise.resolve(
            jsonReply({
              count: artifacts.length,
              artifacts: artifacts.map((a) => ({
                id: a.id,
                kind: a.kind,
                title: a.title,
                version: a.currentVersion,
                sizeBytes: a.sizeBytes,
                tags: a.tags,
                projectTitle: a.projectTitle,
                updatedAt: a.updatedAt,
                snippet: a.previewText.slice(0, 200),
              })),
            }),
          );
        },
      },
      {
        name: 'artifact_read',
        description:
          'Read an artifact from the DROIDEX Library. Returns text (optionally sliced by line numbers) for text/doc/table artifacts, or the local file path for images and binaries.',
        inputSchema: artifactReadShape,
        handler: (raw) => {
          const args = artifactReadSchema.parse(raw);
          const response = library.readArtifact(args.id, args.version);
          if (response.content !== undefined) {
            const lines = response.content.split('\n');
            const start = Math.max(1, args.startLine ?? 1);
            const end = Math.min(lines.length, args.endLine ?? lines.length);
            const sliced =
              args.startLine !== undefined || args.endLine !== undefined
                ? lines.slice(start - 1, end).join('\n')
                : response.content;
            return Promise.resolve(
              jsonReply({
                id: response.artifact.id,
                title: response.artifact.title,
                kind: response.artifact.kind,
                version: response.version,
                totalLines: lines.length,
                content: sliced,
                truncated: response.truncated ?? false,
              }),
            );
          }
          return Promise.resolve(
            jsonReply({
              id: response.artifact.id,
              title: response.artifact.title,
              kind: response.artifact.kind,
              version: response.version,
              mimeType: response.artifact.mimeType,
              objectPath: response.objectPath ?? null,
              designLink: response.artifact.designLink ?? null,
              changeLink: response.artifact.changeLink ?? null,
            }),
          );
        },
      },
    ],
  });
}

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import { factoryGeneratedImagesDir } from '../droidexPaths.js';
import { altSessionRoots } from '../droidProfiles.js';
import { isPathInside } from '../usage/isPathInside.js';
import type { LibraryService, SaveArtifactInput } from './LibraryService.js';
import { inferArtifactKind } from './libraryObjects.js';

export const RECENT_FILES_MS = 30 * 86400000;
export const MAX_ARTIFACT_FILE_BYTES = 25 * 1024 * 1024;

const ignoredFolders = new Set([
  'node_modules',
  'vendor',
  'dist',
  'build',
  'coverage',
  'target',
  '__pycache__',
]);
const ignoredFiles =
  /^(?:agents|claude|readme|license|changelog|contributing|security|code_of_conduct)(?:\..*)?$/i;

function deliverable(path: string): boolean {
  const name = basename(path);
  return (
    !ignoredFiles.test(name) &&
    (inferArtifactKind(name) !== 'file' ||
      /\.(?:pdf|docx|pptx|html|rtf|odt|ods|odp|zip)$/i.test(name))
  );
}

function ignored(part: string): boolean {
  return part.startsWith('.') || ignoredFolders.has(part);
}

// A pasted image has no name of its own: the manifest falls back to this.
const UNNAMED_UPLOAD = /^Attachment\.[a-z0-9]{1,16}$/i;

export function capturedTitle(path: string, content: Buffer, input: SaveArtifactInput): string {
  if (input.tags?.includes('attachment')) {
    const chat = input.threadTitle?.trim();
    if (!chat || !UNNAMED_UPLOAD.test(input.title)) return input.title;
    return `${chat} · ${inferArtifactKind(path) === 'image' ? 'Image' : 'File'}`;
  }
  if (input.authorKind === 'user' || input.title !== basename(path)) return input.title;
  const ext = extname(path);
  const stem = basename(path, ext).replace(/[-_]+/g, ' ').trim();
  if (inferArtifactKind(path) === 'doc' || /\.(?:svg|html)$/i.test(ext)) {
    const header = content.subarray(0, 16384).toString('utf8').trimStart();
    const title = /\.(?:svg|html)$/i.test(ext)
      ? /<title\b[^>]*>([^<]+)<\/title>/i.exec(header)?.[1]
      : /^#\s+(.+?)\s*#*\s*$/m.exec(header)?.[1];
    const clean = title?.replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();
    if (clean) return clean.slice(0, 160);
  }
  if (input.tags?.includes('image'))
    return input.threadTitle?.trim() ? `${input.threadTitle} · Image` : 'Generated image';
  return stem ? stem.charAt(0).toUpperCase() + stem.slice(1) : input.title;
}

export function* filesUnder(dir: string, depth = 3): Generator<string> {
  let entries;
  try {
    if (!lstatSync(dir).isDirectory()) return;
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    // Chats and projects need not have a folder yet.
    return;
  }
  for (const entry of entries) {
    if (ignored(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory() && depth > 0) yield* filesUnder(path, depth - 1);
    else if (entry.isFile()) yield path;
  }
}

interface FileCandidate {
  root: string;
  path: string;
  from: 'output' | 'chat' | 'project' | 'attachment' | 'image' | 'workspace';
  title?: string;
  at?: number;
  since?: number;
}

export type ArtifactOrigin = Pick<
  SaveArtifactInput,
  'appSessionId' | 'provider' | 'modelId' | 'projectId' | 'projectTitle' | 'threadTitle'
>;

export function captureFile(
  library: LibraryService,
  file: FileCandidate,
  origin: ArtifactOrigin = {},
  realRoots?: Map<string, string>,
) {
  const { root, from } = file;
  const path = resolve(root, file.path);
  if (!isPathInside(root, path) || relative(root, path).split(sep).some(ignored)) return;
  if (from !== 'output' && from !== 'attachment' && !deliverable(path)) return;
  if (from === 'project' && /^(?:notes|brief)\.md$/i.test(basename(path))) return;
  let stat;
  try {
    stat = lstatSync(path);
    if (!stat.isFile() || !stat.size || stat.size > MAX_ARTIFACT_FILE_BYTES) return;
    if ((file.at ?? stat.mtimeMs) < (file.since ?? 0)) return;
  } catch {
    // Files referenced in a transcript may no longer exist.
    return;
  }
  const signature = `${String(stat.mtimeMs)}:${String(stat.ctimeMs)}:${String(stat.size)}`;
  const cached = library.getVerifiedCapture(path, signature, stat.ino, origin);
  if (cached) return cached;
  try {
    let realRoot = realRoots?.get(root);
    if (realRoot === undefined) {
      realRoot = realpathSync(root);
      realRoots?.set(root, realRoot);
    }
    // A tool's path may cross a symlink even when the last component is a file.
    if (realpathSync(path) !== join(realRoot, relative(root, path))) return;
  } catch {
    // Files referenced in a transcript may no longer exist.
    return;
  }
  // A project file dates from its last write, so an older run never becomes current.
  const written = from === 'project' ? stat.mtimeMs : (file.at ?? stat.mtimeMs);
  const at = Math.min(Date.now(), Math.trunc(written));
  try {
    const result = library.captureSource(path, signature, {
      ...origin,
      title: file.title ?? basename(path),
      authorKind: from === 'attachment' ? 'user' : 'agent',
      tags: [from],
      capturedAt: at,
      note: `Captured from ${from}`,
    });
    if (result) library.recordVerifiedCapture(path, signature, stat.ino, origin, result.artifact);
    return result;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'EACCES')
    )
      return;
    throw error;
  }
}

const attachments = z.object({
  version: z.literal(1),
  objects: z.record(z.string(), z.unknown()),
});
const sentAttachment = z.object({
  state: z.literal('sent'),
  name: z.string().optional(),
  lastReferencedAt: z.number().finite(),
});

// JSON escapes a Windows separator, so one may read as two backslashes.
const ATTACHMENT_OBJECT = /chat-attachments[\\/]+objects[\\/]+([a-f0-9]{64}\.[a-z0-9]{1,16})\b/g;

const sentAttachmentsCache = new Map<
  string,
  { mtimeMs: number; size: number; sent: Map<string, z.infer<typeof sentAttachment>> }
>();

// The object directory also holds drafts. Only Electron's committed manifest
// establishes that the user actually sent an attachment.
function sentAttachments(profile: string): Map<string, z.infer<typeof sentAttachment>> {
  const manifestPath = join(profile, 'chat-attachments', 'attachments.json');
  let stat;
  try {
    stat = lstatSync(manifestPath);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      sentAttachmentsCache.delete(manifestPath);
      return new Map();
    }
    throw error;
  }
  const cached = sentAttachmentsCache.get(manifestPath);
  if (cached?.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.sent;
  }
  const sent = new Map<string, z.infer<typeof sentAttachment>>();
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return sent;
    throw error;
  }
  for (const [name, value] of Object.entries(attachments.parse(raw).objects)) {
    if (!/^[a-f0-9]{64}\.[a-z0-9]{1,16}$/.test(name)) continue;
    const entry = sentAttachment.safeParse(value);
    if (entry.success) sent.set(name, entry.data);
  }
  sentAttachmentsCache.set(manifestPath, { mtimeMs: stat.mtimeMs, size: stat.size, sent });
  return sent;
}

function attachmentFile(
  profile: string,
  name: string,
  entry: z.infer<typeof sentAttachment>,
): FileCandidate {
  return {
    root: profile,
    path: join(profile, 'chat-attachments', 'objects', name),
    from: 'attachment',
    title: entry.name ?? `Attachment${extname(name)}`,
    at: entry.lastReferencedAt,
  };
}

function* sentFiles(profile: string, since: number): Generator<FileCandidate> {
  for (const [name, entry] of sentAttachments(profile)) {
    if (entry.lastReferencedAt >= since) yield attachmentFile(profile, name, entry);
  }
}

/** The files a call to one of the harnesses' edit tools writes. */
export function writePaths(name: string, args: unknown): string[] {
  if (
    !/^(?:create|write|write_file|writefile|edit|edit_file|multiedit|apply_?patch|str_replace_editor)$/i.test(
      name,
    )
  )
    return [];
  const values = new Map(Object.entries(args && typeof args === 'object' ? args : {}));
  if (
    name.toLowerCase() === 'str_replace_editor' &&
    !['create', 'insert', 'str_replace'].includes(String(values.get('command')))
  )
    return [];
  const changes: unknown = values.get('changes');
  if (Array.isArray(changes)) {
    return changes.flatMap((change: unknown) =>
      typeof change === 'string' && /^(?:add|update) /.test(change)
        ? [change.slice(change.indexOf(' ') + 1)]
        : [],
    );
  }
  const patch: unknown =
    typeof args === 'string'
      ? args
      : (values.get('patch') ?? values.get('input') ?? values.get('diff'));
  if (typeof patch === 'string' && /patch/i.test(name)) {
    return Array.from(patch.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm), (m) => m[1].trim());
  }
  for (const key of ['file_path', 'filePath', 'path', 'file', 'target_file', 'filename']) {
    const path: unknown = values.get(key);
    if (typeof path === 'string') return [path];
  }
  return [];
}

function isImageGenerationTool(name?: string): boolean {
  return name === 'image_generation' || name === 'GenerateImage';
}

function generatedImagePaths(event: TranscriptEvent): string[] {
  const paths: string[] = [];
  const add = (candidate: string | undefined) => {
    const trimmed = candidate?.trim();
    if (!trimmed) return;
    const expanded =
      trimmed === '~' || trimmed.startsWith('~/') ? join(homedir(), trimmed.slice(1)) : trimmed;
    if (inferArtifactKind(expanded) === 'image' && !paths.includes(expanded)) paths.push(expanded);
  };
  const text = event.text?.trim() ?? '';
  if (text) {
    if (!text.includes('\n')) add(text);
    let saved: string | undefined;
    for (const match of text.matchAll(/^Saved to:\s*(.+)$/gim)) {
      const candidate = match[1].trim();
      if (candidate) saved = candidate;
    }
    add(saved);
  }
  for (const image of event.images ?? []) add(image);
  return paths;
}

// The transcript can interleave tool calls. Keep only paths, never full tool
// inputs, and require a matching successful result before reading a file.
export class SessionFiles {
  private readonly pending = new Map<string, string[] | 'image'>();
  private readonly written = new Map<string, number>();
  private readonly generatedImages = new Map<string, { candidates: string[]; at: number }>();
  private readonly labels = new Map<string, string>();
  // Uploads the user sent in this chat, by object file name.
  private readonly attachments = new Set<string>();
  private partial = '';
  private messageId?: string;

  // A link supplies a name only. It never authorizes opening its target.
  private observeLabels(event: TranscriptEvent, text: string) {
    // Droid emits adjacent deltas with distinct event IDs and no textUpdate.
    const id = event.textUpdate?.messageId;
    const chunk =
      (this.messageId === id && event.textUpdate?.kind !== 'snapshot' ? this.partial : '') + text;
    this.messageId = id;
    this.partial = chunk.slice(-1024);
    if (!text.includes(')')) return;
    for (const match of chunk.matchAll(/\[([^\]\n]{1,160})\]\(([^)\n]{1,2048})\)/g)) {
      const label = match[1].replace(/[*`]/g, '').trim();
      let target = match[2].trim().replace(/^<|>$/g, '');
      if (!label || /^(?:download|open|here|file|link|image|view|click here)$/i.test(label))
        continue;
      try {
        target = decodeURIComponent(target);
      } catch {
        continue;
      }
      if (label !== basename(target) && deliverable(target)) this.labels.set(target, label);
    }
  }

  titleFor(path: string, root: string): string | undefined {
    const absolute = resolve(root, path);
    const local = relative(root, absolute);
    return this.labels.get(absolute) ?? this.labels.get(local) ?? this.labels.get(`./${local}`);
  }

  observe(event: TranscriptEvent): void {
    if (event.role !== 'primary' || event.transient) return;
    if (event.kind === 'text' && event.author === 'user') {
      const refs = [event.text ?? '', ...(event.images ?? [])].join('\n');
      for (const match of refs.matchAll(ATTACHMENT_OBJECT)) this.attachments.add(match[1]);
    }
    if (event.kind === 'text' && event.author !== 'user' && event.text)
      this.observeLabels(event, event.text);
    else this.partial = '';
    if (!event.toolUseId) return;
    if (event.kind === 'tool_call') {
      this.pending.delete(event.toolUseId);
      if (event.interrupted) return;
      if (isImageGenerationTool(event.toolName)) {
        this.pending.set(event.toolUseId, 'image');
        return;
      }
      const paths = writePaths(event.toolName ?? '', event.toolArgs).filter(deliverable);
      if (paths.length) this.pending.set(event.toolUseId, paths);
    } else if (event.kind === 'tool_result') {
      const paths = this.pending.get(event.toolUseId);
      this.pending.delete(event.toolUseId);
      if (!paths || event.isError || event.interrupted) return;
      if (paths === 'image') {
        const candidates = generatedImagePaths(event);
        if (candidates.length)
          this.generatedImages.set(candidates[0], { candidates, at: event.ts });
      } else for (const path of paths) this.written.set(path, event.ts);
    }
  }

  capture(
    library: LibraryService,
    summary: SessionSummary,
    project?: { id: string; title: string },
    since = 0,
  ): number {
    if (this.written.size === 0 && this.attachments.size === 0 && this.generatedImages.size === 0) {
      return 0;
    }
    return library.inBatch(() => {
      const origin = sessionOrigin(summary, project);
      const realRoots = new Map<string, string>();
      let count = 0;
      if (summary.cwd && isAbsolute(summary.cwd)) {
        for (const [path, at] of this.written) {
          if (at < since) continue;
          if (
            captureFile(
              library,
              {
                root: summary.cwd,
                path,
                at,
                title: this.titleFor(path, summary.cwd),
                from: 'workspace',
              },
              origin,
              realRoots,
            )?.changed
          )
            count++;
        }
      }
      // An upload names the chat it was sent in, so it can be found and named by it.
      if (this.attachments.size) {
        const sent = sentAttachments(library.userDataDir);
        for (const name of this.attachments) {
          const entry = sent.get(name);
          if (!entry || entry.lastReferencedAt < since) continue;
          if (
            captureFile(
              library,
              attachmentFile(library.userDataDir, name, entry),
              origin,
              realRoots,
            )?.changed
          )
            count++;
        }
      }
      if (this.generatedImages.size) {
        const imageRoots = [
          join(library.userDataDir, 'provider-sessions', 'images'),
          factoryGeneratedImagesDir(),
          ...altSessionRoots().map((entry) => join(dirname(entry.root), 'generated-images')),
          ...(summary.cwd && isAbsolute(summary.cwd) ? [summary.cwd] : []),
        ];
        for (const { candidates, at } of this.generatedImages.values()) {
          if (at < since) continue;
          const resolvedCandidates = candidates.flatMap((candidate) => {
            const root = imageRoots.find((dir) => isPathInside(dir, resolve(dir, candidate)));
            return root ? [{ root, path: resolve(root, candidate) }] : [];
          });
          if (
            resolvedCandidates.some(({ path }) => library.isCaptureDeleted(path, origin.projectId))
          )
            continue;
          for (const { root, path } of resolvedCandidates) {
            const result = captureFile(
              library,
              { root, path, at, title: this.titleFor(path, root), from: 'image' },
              origin,
              realRoots,
            );
            if (result) {
              if (result.changed) count++;
              break;
            }
            // Only fall back to the inline preview when the saved original is gone.
            if (existsSync(path)) break;
          }
        }
      }
      return count;
    });
  }
}

function sessionOrigin(
  summary: SessionSummary,
  project?: { id: string; title: string },
): ArtifactOrigin & { appSessionId: string } {
  return {
    appSessionId: summary.appSessionId,
    provider: summary.provider,
    modelId: summary.modelId,
    threadTitle: summary.title,
    projectId: project?.id,
    projectTitle: project?.title,
  };
}

/** Saves what a finished turn left behind: files it wrote or received, its outputs folder and DROIDEX's own folders. */
export function captureTurnFiles(
  library: LibraryService,
  summary: SessionSummary,
  turn: { files?: SessionFiles; project?: { id: string; title: string }; since: number },
): void {
  const { files, project, since } = turn;
  const projects = new Map(project ? [[project.id, project.title]] : []);
  const realRoots = new Map<string, string>();
  library.inBatch(() => {
    files?.capture(library, summary, project);
    library.captureOutputsDir(sessionOrigin(summary, project), files);
    for (const [file, origin] of profileFiles(library, since, projects, summary))
      captureFile(library, file, origin, realRoots);
  });
}

export function* profileFiles(
  library: LibraryService,
  since: number,
  projectTitles: ReadonlyMap<string, string>,
  live?: SessionSummary,
): Generator<[FileCandidate, ArtifactOrigin]> {
  const root = library.userDataDir;
  const chats = join(root, 'chats');
  if (!live || live.workspaceKind === 'none' || live.cwd === chats) {
    const folder = live?.teammate ? join(root, 'teammates', live.teammate.id) : chats;
    for (const path of filesUnder(folder)) yield [{ root, path, from: 'chat', since }, {}];
  }
  const projects = join(root, 'projects');
  for (const [projectId, projectTitle] of projectTitles) {
    if (basename(projectId) !== projectId || ignored(projectId)) continue;
    for (const path of filesUnder(join(projects, projectId), 4))
      yield [
        { root, path, from: 'project', since },
        { projectId, projectTitle },
      ];
  }
  if (!live) {
    const sessions = library.outputSessions();
    for (const path of filesUnder(library.outputsRootDir, 4)) {
      const session = relative(library.outputsRootDir, path).split(sep)[0];
      yield [
        { root, path, from: 'output', since },
        sessions.get(join(library.outputsRootDir, session)) ?? {},
      ];
    }
    for (const path of filesUnder(join(root, 'provider-sessions', 'images'), 0)) {
      if (!basename(path).startsWith('tool-') && inferArtifactKind(path) === 'image')
        yield [{ root, path, from: 'image', since }, {}];
    }
  }
  for (const file of sentFiles(root, since)) yield [file, {}];
}

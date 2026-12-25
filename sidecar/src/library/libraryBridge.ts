import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import type {
  ClientCommand,
  LibraryCommand,
  LibraryEvent,
  ProviderKind,
  ServerEvent,
} from '@droidex/protocol';
import { errMsg } from '../errors.js';
import type { LibraryService } from './LibraryService.js';
import {
  discoverImportCandidates,
  installDroidexMemorySkill,
  MAX_AGENT_IMPORT_BYTES,
} from './libraryImport.js';
import type { TidyModel } from './memoryTidy.js';

interface LibraryBridgeDeps {
  library: LibraryService;
  syncLibrary: LibraryService['runBackfill'];
  emit: (event: ServerEvent) => void;
  startImportAgentSession?: (input: {
    sourcePaths: string[];
    provider?: ProviderKind;
    modelId?: string;
    cwd?: string;
  }) => Promise<string | undefined>;
  startTidySession?: (prompt: string, model: TidyModel) => Promise<void>;
}

function isLibraryCommand(command: ClientCommand): command is LibraryCommand {
  return command.type.startsWith('library.');
}

export function createLibraryCommandHandler(deps: LibraryBridgeDeps) {
  const { library } = deps;

  return async (
    command: ClientCommand,
    reply?: (event: LibraryEvent) => void,
  ): Promise<boolean> => {
    if (!isLibraryCommand(command)) return false;
    const emit = (event: LibraryEvent) => {
      if (reply) reply(event);
      else deps.emit(event);
    };
    const emitSnapshot = (
      requestId?: string,
      opts?: { provider?: ProviderKind; projectId?: string; workspaceKey?: string },
    ) => {
      emit({
        type: 'library.snapshot',
        ...(requestId ? { requestId } : {}),
        snapshot: library.snapshot(opts),
      });
    };
    const requestId = 'requestId' in command ? command.requestId : undefined;
    try {
      switch (command.type) {
        case 'library.snapshot': {
          emitSnapshot(requestId, {
            provider: command.provider,
            projectId: command.projectId,
            workspaceKey: command.workspaceKey,
          });
          return true;
        }
        case 'library.artifact.search': {
          const artifacts = library.searchArtifacts({
            query: command.query,
            kind: command.kind,
            excludeKind: command.excludeKind,
            uploads: command.uploads,
            // Browsing shows the work; only words typed in search look through the rest.
            teamFiles: Boolean(command.query?.trim()),
            projectId: command.projectId,
            tag: command.tag,
            sortBy: command.sortBy,
            limit: command.limit,
            includeArchived: command.includeArchived,
          });
          emit({
            type: 'library.artifact.search.result',
            requestId: command.requestId,
            artifacts,
          });
          return true;
        }
        case 'library.artifact.resolve': {
          const results = library.checkAttachments(command.attachments);
          emit({
            type: 'library.artifact.resolve.result',
            requestId: command.requestId,
            results,
          });
          return true;
        }
        case 'library.memory.search': {
          const memories = library.memory
            .searchForUi({
              query: command.query,
              includeRetired: command.includeRetired,
            })
            .map((entry) =>
              entry.sourceQuote && entry.sourceQuote.length > 400
                ? { ...entry, sourceQuote: entry.sourceQuote.slice(0, 400) }
                : entry,
            );
          emit({
            type: 'library.memory.search.result',
            requestId: command.requestId,
            memories,
          });
          return true;
        }
        case 'library.artifact.read': {
          const content = library.readArtifact(command.id, command.version);
          emit({
            type: 'library.artifact.content',
            requestId: command.requestId,
            content,
          });
          return true;
        }
        case 'library.artifact.create': {
          const artifact = library.saveArtifact({
            title: command.title,
            kind: command.kind,
            content: command.content,
            sourcePath: command.sourcePath,
            mimeType: command.mimeType,
            tags: command.tags,
            projectId: command.projectId,
            projectTitle: command.projectTitle,
            note: command.note,
            authorKind: 'user',
          });
          emit({
            type: 'library.artifact.created',
            ...(requestId ? { requestId } : {}),
            artifact,
          });
          emitSnapshot(requestId);
          return true;
        }
        case 'library.artifact.update': {
          library.updateArtifact({
            id: command.id,
            title: command.title,
            content: command.content,
            tags: command.tags,
            pinned: command.pinned,
            archived: command.archived,
            note: command.note,
            baseVersion: command.baseVersion,
            restoreVersion: command.restoreVersion,
          });
          emitSnapshot(requestId);
          return true;
        }
        case 'library.artifact.delete': {
          library.deleteArtifact(command.id);
          emitSnapshot(requestId);
          return true;
        }
        case 'library.memory.create': {
          library.memory.remember({
            scope: command.scope,
            kind: command.kind,
            text: command.text,
            whenCondition: command.whenCondition,
            topics: command.topics,
            personal: command.personal,
            workspaceKey: command.workspaceKey,
            workspaceLabel: command.workspaceLabel,
            projectId: command.projectId,
            projectTitle: command.projectTitle,
            sourceKind: 'user',
            sourceLabel: 'Added in Library',
          });
          emitSnapshot(requestId);
          return true;
        }
        case 'library.memory.update': {
          library.memory.update({
            id: command.id,
            text: command.text,
            scope: command.scope,
            kind: command.kind,
            whenCondition: command.whenCondition,
            topics: command.topics,
            personal: command.personal,
            status: command.status,
            workspaceKey: command.workspaceKey,
            workspaceLabel: command.workspaceLabel,
            projectId: command.projectId,
            projectTitle: command.projectTitle,
          });
          emitSnapshot(requestId);
          return true;
        }
        case 'library.memory.undoAgentChange': {
          library.memory.undoAgentChange(command.id);
          emitSnapshot(requestId);
          return true;
        }
        case 'library.memory.tidy.configure': {
          library.tidy.configure({
            enabled: command.enabled,
            provider: command.provider,
            modelId: command.modelId,
          });
          emitSnapshot(requestId);
          return true;
        }
        case 'library.memory.tidy.run': {
          if (!deps.startTidySession) throw new Error('Tidy-up is not available here.');
          await library.tidy.run(deps.startTidySession);
          emitSnapshot(command.requestId);
          return true;
        }
        case 'library.memory.learning.configure': {
          library.learning.configure(command.enabled);
          emitSnapshot(command.requestId);
          return true;
        }
        case 'library.memory.suggestion.answer': {
          library.learning.suggestions.answer(command.id, command.accept);
          emitSnapshot(command.requestId);
          return true;
        }
        case 'library.memory.delete': {
          library.memory.delete(command.id);
          emitSnapshot(requestId);
          return true;
        }
        case 'library.memory.deleteGroup': {
          library.memory.deleteGroup(command.target);
          emitSnapshot(requestId);
          return true;
        }
        case 'library.memory.bulkAction': {
          library.memory.bulk(command.action, command.ids);
          emitSnapshot(requestId);
          return true;
        }
        case 'library.backfill.run': {
          const outcome = await deps.syncLibrary();
          emit({
            type: 'library.backfill.result',
            requestId: command.requestId,
            artifactsAdded: outcome.artifactsAdded,
            memoriesAdded: outcome.memoriesAdded,
          });
          return true;
        }
        case 'library.memory.headerPreview': {
          emit({
            type: 'library.memory.headerPreview.result',
            requestId: command.requestId,
            preview: library.previewHeader({
              provider: command.provider,
              projectId: command.projectId,
              workspaceKey: command.workspaceKey,
            }),
          });
          return true;
        }
        case 'library.profile.update': {
          library.updateProfile(command.patch);
          emitSnapshot(requestId);
          return true;
        }
        case 'library.import.scan': {
          const scanned = library.scanImportSources();
          emit({
            type: 'library.import.sources',
            requestId: command.requestId,
            sources: scanned.sources,
            totalBytes: scanned.totalBytes,
            maxAgentBytes: scanned.maxAgentBytes,
          });
          return true;
        }
        case 'library.import.run': {
          if (command.mode === 'agent' && deps.startImportAgentSession) {
            const allowed = new Map(
              discoverImportCandidates().map((c) => [resolve(c.path), c.path]),
            );
            const chosenPaths: string[] = [];
            let totalBytes = 0;
            for (const rawPath of command.sourcePaths) {
              const path = allowed.get(resolve(rawPath));
              if (!path) continue;
              try {
                const stat = statSync(path);
                if (!stat.isFile() || stat.size === 0) continue;
                chosenPaths.push(path);
                totalBytes += stat.size;
              } catch {
                // Skip unreadable path.
              }
            }
            if (totalBytes > MAX_AGENT_IMPORT_BYTES) {
              throw new Error(
                `Selected files total ${String(Math.round(totalBytes / 1024))} KB, which exceeds the ${String(Math.round(MAX_AGENT_IMPORT_BYTES / 1024))} KB agent import cap. Untick larger files or use instant local extraction.`,
              );
            }
            const sessionId = await deps.startImportAgentSession({
              sourcePaths: chosenPaths,
              provider: command.provider,
              modelId: command.modelId,
              cwd: command.cwd,
            });
            emit({
              type: 'library.import.result',
              requestId: command.requestId,
              importedCount: 0,
              skippedDuplicateCount: 0,
              replacedCount: 0,
              ...(sessionId ? { sessionId } : {}),
              message:
                'Read-only agent session started to import selected memories into DROIDEX memory.',
            });
            return true;
          }
          const outcome = library.runLocalImport(command.sourcePaths);
          emit({
            type: 'library.import.result',
            requestId: command.requestId,
            ...outcome,
          });
          emitSnapshot();
          return true;
        }
        case 'library.skill.install': {
          const installed = installDroidexMemorySkill();
          emit({
            type: 'library.skill.installed',
            requestId: command.requestId,
            path: installed.path,
            created: installed.created,
          });
          return true;
        }
      }
      command satisfies never;
      return false;
    } catch (error) {
      emit({
        type: 'library.error',
        ...(requestId ? { requestId } : {}),
        message: errMsg(error),
      });
      return true;
    }
  };
}

export function buildAgentImportPrompt(sourcePaths: readonly string[]): string {
  return [
    'Read the following local memory and instruction files (read-only; do not modify any files on disk).',
    'Extract durable, atomic rules, workspace facts, and personal items and call `memory_remember` to save each distinct item into DROIDEX shared memory (<= 300 chars, with the exact file:line in `quote`).',
    'For an item about one repository, use scope `workspace` and pass that repository as `workspacePath`; an item that holds everywhere is a `preference`.',
    'Skip outdated task chatter, duplicates, and anything the repository already documents. Mark personal details (identity, family, contact info) with `personal: true`.',
    'Files to read:',
    ...sourcePaths.map((p) => `- ${p}`),
    `Run id: ${randomUUID().slice(0, 8)}`,
  ].join('\n');
}

import { unlink } from 'node:fs/promises';
import {
  isFileImport,
  isServedImport,
  NATIVE_IMPORT_PROVIDERS,
  parseNativeSessionLookup,
  type ClientCommand,
  type DroidProfile,
  type HistorySearchReply,
  type NativeImportProvider,
  type NativeSessionCandidate,
  type ServedImportProvider,
  type ServerEvent,
  type SessionSummary,
} from '@droidex/protocol';
import { loadSessionTranscriptWindow, resolveSessionChain } from './history.js';
import { isHistorySearchUnavailableError } from './historySearchSchema.js';
import { errMsg } from './errors.js';
import { canonicalPath } from './filesystemPaths.js';
import { HarnessSavedChats, type SavedChatsProvider } from './harnessSavedChats.js';
import { MANAGED_BY_BOT } from './ownedSession.js';
import {
  attachExistingSessionIds,
  buildImportedProviderTranscript,
  listNativeSessions,
  matchesFilter,
  NATIVE_LIST_LIMIT,
  locateNativeDroidSessionFile,
  writeImportedProviderTranscriptFile,
  type NativeSessionLookup,
  type NativeSessionLookupOptions,
  type NativeSessionSources,
} from './nativeSessionImport.js';
import type { SessionFileChange } from './sessionFileCache.js';
import type { SessionSummaryPatch } from './SessionRegistry.js';
import { transcriptToMarkdown } from './sessionMarkdown.js';

type Emit = (event: ServerEvent) => void;

export interface SessionHistoryQueriesDependencies {
  searchSessions: (
    query: string,
    isStale: () => boolean,
    minTs: number | undefined,
    excluded: readonly string[],
  ) => Promise<HistorySearchReply>;
  resolveSummary: (appSessionId: string) => SessionSummary | undefined;
  /** Bot chats stay out of ordinary search, native listing and import. */
  isBotSession: (appSessionId: string) => boolean;
  /** Every id a Bot chat answers to. */
  botSessionAliases: () => readonly string[];
  whenBootReconciled: () => Promise<void>;
  nativeSessionLookup: (options?: NativeSessionLookupOptions) => NativeSessionLookup;
  indexSessionFiles: (change: SessionFileChange | null) => Promise<void>;
  updateStoredSummary: (
    id: string,
    patch: SessionSummaryPatch,
  ) => Promise<SessionSummary | undefined>;
  /** Brings in the turns a chat's session took outside DROIDEX. */
  syncOutsideTurns?: (appSessionId: string) => Promise<void> | undefined;
  nativeSessionSources?: Partial<NativeSessionSources>;
  savedChatsProvider: SavedChatsProvider;
  emit: Emit;
}

export class SessionHistoryQueries {
  // Newest sessions.search requestId; older in-flight scans check staleness
  // against this and stop early instead of finishing a discarded scan.
  private latestSearchRequestId: string | null = null;
  private readonly inFlightImports = new Map<string, Promise<void>>();
  private readonly savedChats: HarnessSavedChats;

  constructor(private readonly d: SessionHistoryQueriesDependencies) {
    this.savedChats = new HarnessSavedChats(d.savedChatsProvider);
  }

  async search(cmd: Extract<ClientCommand, { type: 'sessions.search' }>): Promise<void> {
    // Track the newest query so a superseded FTS query stops before
    // publishing results the renderer would discard by requestId anyway.
    this.latestSearchRequestId = cmd.requestId;
    const isStale = (): boolean => this.latestSearchRequestId !== cmd.requestId;
    try {
      await this.d.whenBootReconciled();
      if (isStale()) return;
      const reply = await this.d.searchSessions(
        cmd.query,
        isStale,
        cmd.minTs,
        this.d.botSessionAliases(),
      );
      if (!isStale()) {
        this.d.emit({
          type: 'sessions.searchResults',
          requestId: cmd.requestId,
          results: reply.results.filter((result) => !this.d.isBotSession(result.appSessionId)),
          indexingIncomplete: reply.indexingIncomplete,
        });
      }
    } catch (error) {
      if (!isHistorySearchUnavailableError(error)) throw error;
      if (!isStale()) {
        this.d.emit({
          type: 'error',
          code: 'history.search_unavailable',
          requestId: cmd.requestId,
          message: errMsg(error),
          recoverable: false,
        });
      }
    }
  }

  async listNative(cmd: Extract<ClientCommand, { type: 'sessions.listNative' }>): Promise<void> {
    try {
      await this.d.whenBootReconciled();

      const findExistingAppSessionId = this.d.nativeSessionLookup();
      const findAnyAppSessionId = this.d.nativeSessionLookup({ includeUnclaimedExternal: true });
      const limit = cmd.limit ?? NATIVE_LIST_LIMIT;
      const query = cmd.query?.trim() ?? '';
      const lookup = parseNativeSessionLookup(query);
      const named = cmd.provider ?? lookup?.provider;
      const asked: readonly NativeImportProvider[] = named ? [named] : NATIVE_IMPORT_PROVIDERS;
      const served = asked.filter(isServedImport);
      const emitList = (
        sessions: NativeSessionCandidate[],
        checkedProviders: readonly NativeImportProvider[],
        rest: { stillReading?: NativeImportProvider[]; unread?: NativeImportProvider[] } = {},
      ) => {
        this.d.emit({
          type: 'sessions.nativeList',
          requestId: cmd.requestId,
          sessions: sessions
            .filter((candidate) => !this.isBotNativeCandidate(candidate, findAnyAppSessionId))
            .slice(0, limit),
          ...(lookup
            ? {
                exactLookup: {
                  nativeSessionId: lookup.nativeSessionId,
                  checkedProviders: [...checkedProviders],
                },
              }
            : {}),
          ...rest,
        });
      };

      const fromFiles = asked.filter(isFileImport);
      const reading = this.servedCandidates(served, named !== undefined);
      const sessions =
        fromFiles.length > 0
          ? await listNativeSessions(
              {
                ...(cmd.provider && isFileImport(cmd.provider) ? { provider: cmd.provider } : {}),
                ...(cmd.cwd ? { cwd: cmd.cwd } : {}),
                ...(cmd.query ? { query: cmd.query } : {}),
                // Room for every Bot chat, dropped above, so none crowds out an ordinary one.
                limit: limit + this.d.botSessionAliases().length,
                findExistingAppSessionId,
              },
              this.d.nativeSessionSources,
            )
          : [];
      const stillReading = served.filter((provider) => !this.savedChats.isRead(provider));
      if (fromFiles.length > 0 && stillReading.length > 0)
        emitList(sessions, fromFiles, { stillReading });

      const cwd = cmd.cwd ? canonicalPath(cmd.cwd) : null;
      const { candidates, failed } = await reading;
      const found = candidates.filter((candidate) =>
        lookup
          ? candidate.nativeSessionId === lookup.nativeSessionId
          : matchesFilter(candidate, cwd, query.toLowerCase()),
      );
      emitList(
        [...sessions, ...attachExistingSessionIds(found, findExistingAppSessionId)].sort(
          (left, right) => right.updatedAt - left.updatedAt,
        ),
        asked.filter((provider) => !failed.includes(provider)),
        failed.length > 0 ? { unread: failed } : {},
      );
    } catch (error) {
      console.error(`Native session listing failed: ${errMsg(error)}`);
      this.d.emit({
        type: 'error',
        code: 'sessions.list_native_failed',
        requestId: cmd.requestId,
        message: errMsg(error),
        recoverable: true,
      });
    }
  }

  /** One harness that does not answer costs the list its own chats, unless it alone was asked. */
  private async servedCandidates(
    served: readonly ServedImportProvider[],
    isNamed: boolean,
  ): Promise<{ candidates: NativeSessionCandidate[]; failed: NativeImportProvider[] }> {
    const failed: NativeImportProvider[] = [];
    const lists = await Promise.all(
      served.map((provider) =>
        this.savedChats.candidates(provider).catch((error: unknown) => {
          if (isNamed) throw error;
          failed.push(provider);
          console.warn(`${provider} did not list its sessions: ${errMsg(error)}`);
          return [];
        }),
      ),
    );
    return { candidates: lists.flat(), failed };
  }

  async importNative(
    cmd: Extract<ClientCommand, { type: 'sessions.importNative' }>,
  ): Promise<void> {
    // Serialize by nativeSessionId across providers and Droid profiles because
    // Claude/OpenCode share providerSessionsDir()/<id>.jsonl and Droid profiles
    // share session_file_cache keyed by providerSessionId.
    const key = cmd.nativeSessionId;
    const prior = this.inFlightImports.get(key);
    const run = (async () => {
      if (prior) await prior;
      await this.performNativeImport(cmd);
    })();
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.inFlightImports.set(key, settled);
    try {
      await run;
    } finally {
      if (this.inFlightImports.get(key) === settled) this.inFlightImports.delete(key);
    }
  }

  private async performNativeImport(
    cmd: Extract<ClientCommand, { type: 'sessions.importNative' }>,
  ): Promise<void> {
    try {
      await this.d.whenBootReconciled();
      if (this.isBotNativeCandidate(cmd)) throw new Error(MANAGED_BY_BOT);
      const existing = this.resolveExistingNativeSession(cmd);
      if (existing) {
        this.refuseBot(existing.appSessionId);
        await this.d.syncOutsideTurns?.(existing.appSessionId);
        this.d.emit({
          type: 'sessions.nativeImported',
          requestId: cmd.requestId,
          ok: true,
          session: existing,
          alreadyImported: true,
        });
        return;
      }

      const result =
        cmd.provider === 'droid'
          ? await this.importDroidNativeSession(cmd.nativeSessionId, cmd.droidProfile)
          : await this.importExternalNativeSession(cmd.provider, cmd.nativeSessionId);
      this.refuseBot(result.session.appSessionId);

      this.d.emit({
        type: 'sessions.nativeImported',
        requestId: cmd.requestId,
        ok: true,
        session: result.session,
        ...(result.alreadyImported ? { alreadyImported: true } : {}),
      });
    } catch (error) {
      console.error(`Native session import failed: ${errMsg(error)}`);
      this.d.emit({
        type: 'sessions.nativeImported',
        requestId: cmd.requestId,
        ok: false,
        message: errMsg(error),
      });
    }
  }

  private resolveExistingNativeSession(
    cmd: Extract<ClientCommand, { type: 'sessions.importNative' }>,
  ): SessionSummary | undefined {
    const existingId = this.d.nativeSessionLookup()({
      provider: cmd.provider,
      nativeSessionId: cmd.nativeSessionId,
      ...(cmd.droidProfile ? { droidProfile: cmd.droidProfile } : {}),
    });
    if (!existingId) return undefined;
    const summary = this.d.resolveSummary(existingId);
    if (!summary) return undefined;
    if (cmd.provider === 'droid' && summary.droidProfile !== cmd.droidProfile) {
      return undefined;
    }
    return summary;
  }

  /** Whether a native session is reserved by or belongs to a Bot chat, claimed or unclaimed. */
  private isBotNativeCandidate(
    candidate: {
      provider: NativeImportProvider;
      nativeSessionId: string;
      droidProfile?: DroidProfile;
      existingAppSessionId?: string;
    },
    findAnyAppSessionId: NativeSessionLookup = this.d.nativeSessionLookup({
      includeUnclaimedExternal: true,
    }),
  ): boolean {
    if (this.d.isBotSession(candidate.nativeSessionId)) return true;
    if (
      candidate.existingAppSessionId !== undefined &&
      this.d.isBotSession(candidate.existingAppSessionId)
    )
      return true;
    const mappedId = findAnyAppSessionId({
      provider: candidate.provider,
      nativeSessionId: candidate.nativeSessionId,
      ...(candidate.droidProfile ? { droidProfile: candidate.droidProfile } : {}),
    });
    return mappedId !== undefined && this.d.isBotSession(mappedId);
  }

  /** Import never writes, indexes or claims a chat the Bot holds, checked again after each wait. */
  private refuseBot(appSessionId: string): void {
    if (this.d.isBotSession(appSessionId)) throw new Error(MANAGED_BY_BOT);
  }

  private validateIndexedImportedSession(
    appSessionId: string,
    missingMessage: string,
    validateSummary: (summary: SessionSummary) => void,
  ): void {
    this.refuseBot(appSessionId);
    const indexed = this.d.resolveSummary(appSessionId);
    if (!indexed) throw new Error(missingMessage);
    validateSummary(indexed);
  }

  private async commitImportedSessionClaim(
    appSessionId: string,
    missingMessage: string,
    validateSummary: (summary: SessionSummary) => void,
  ): Promise<SessionSummary> {
    this.refuseBot(appSessionId);
    const stored = await this.d.updateStoredSummary(appSessionId, {});
    const session = this.d.resolveSummary(stored?.appSessionId ?? appSessionId);
    if (!session) throw new Error(missingMessage);
    validateSummary(session);
    return session;
  }

  private async importDroidNativeSession(
    nativeSessionId: string,
    droidProfile?: DroidProfile,
  ): Promise<{ session: SessionSummary; alreadyImported?: boolean }> {
    const located = locateNativeDroidSessionFile(
      nativeSessionId,
      droidProfile,
      this.d.nativeSessionSources,
    );
    if (!located || located.droidProfile !== droidProfile) {
      throw new Error('This Droid session file could not be found on disk.');
    }
    const conflicting = this.d.resolveSummary(nativeSessionId);
    if (
      conflicting &&
      (conflicting.provider !== 'droid' || conflicting.droidProfile !== droidProfile)
    ) {
      throw new Error('A different session with this ID is already tracked in DROIDEX.');
    }
    this.refuseBot(nativeSessionId);
    const missingMessage = 'This Droid session has no completed conversation to import.';
    const validateDroid = (summary: SessionSummary): void => {
      if (summary.provider !== 'droid' || summary.droidProfile !== droidProfile) {
        throw new Error('This Droid session belongs to a different profile.');
      }
    };
    await this.d.indexSessionFiles({ providerSessionId: nativeSessionId, path: located.path });
    this.validateIndexedImportedSession(nativeSessionId, missingMessage, validateDroid);
    const session = await this.commitImportedSessionClaim(
      nativeSessionId,
      missingMessage,
      validateDroid,
    );
    return { session };
  }

  private async importExternalNativeSession(
    provider: Exclude<NativeImportProvider, 'droid'>,
    nativeSessionId: string,
  ): Promise<{ session: SessionSummary; alreadyImported?: boolean }> {
    const missingMessage = 'The imported session could not be indexed.';
    const validateProvider = (summary: SessionSummary): void => {
      if (summary.provider !== provider) {
        throw new Error('A session from another provider already uses this ID in DROIDEX.');
      }
    };

    // If a prior attempt already wrote and indexed this transcript before a
    // durability checkpoint failed, finish claiming that same session rather
    // than writing a duplicate file (especially for Codex random UUIDs).
    const unclaimedId = this.d.nativeSessionLookup({ includeUnclaimedExternal: true })({
      provider,
      nativeSessionId,
    });
    if (unclaimedId) {
      this.refuseBot(unclaimedId);
      const unclaimedSummary = this.d.resolveSummary(unclaimedId);
      if (unclaimedSummary?.provider === provider) {
        const session = await this.commitImportedSessionClaim(
          unclaimedId,
          missingMessage,
          validateProvider,
        );
        return { session };
      }
    }

    const transcript = isServedImport(provider)
      ? await this.savedChats.transcript(provider, nativeSessionId)
      : await buildImportedProviderTranscript(
          { provider, nativeSessionId },
          this.d.nativeSessionSources,
        );
    const conflicting = this.d.resolveSummary(transcript.appSessionId);
    if (conflicting && conflicting.provider !== provider) {
      throw new Error('A session from another provider already uses this ID in DROIDEX.');
    }
    this.refuseBot(transcript.appSessionId);
    if (
      transcript.resumeId &&
      this.isBotNativeCandidate({ provider, nativeSessionId: transcript.resumeId })
    )
      throw new Error(MANAGED_BY_BOT);
    const written = await writeImportedProviderTranscriptFile(transcript);
    let indexed = false;
    try {
      await this.d.indexSessionFiles({
        providerSessionId: transcript.providerSessionId,
        path: written.path,
      });
      indexed = true;
      this.validateIndexedImportedSession(
        transcript.appSessionId,
        missingMessage,
        validateProvider,
      );
    } catch (error) {
      if (!written.alreadyExisted) {
        await unlink(written.path).catch(() => undefined);
        if (indexed) {
          await this.d
            .indexSessionFiles({
              providerSessionId: transcript.providerSessionId,
              path: written.path,
            })
            .catch(() => undefined);
        }
      }
      throw error;
    }

    // Keep the written transcript once updateStoredSummary starts:
    // HistoryPersistence may already have accepted or committed the
    // app_sessions row, so unlinking on a checkpoint error would leave a
    // transcript-less chat once durability succeeds.
    const session = await this.commitImportedSessionClaim(
      transcript.appSessionId,
      missingMessage,
      validateProvider,
    );
    return { session, ...(written.alreadyExisted ? { alreadyImported: true } : {}) };
  }

  // Reads the stored .jsonl files straight from disk, so the export is
  // complete even for a chat the renderer never opened (its transcript is not
  // in memory). Compaction rekeys the backing session, so the full chain must
  // be replayed like the chat scrollback — otherwise pre-compaction messages
  // silently vanish from the export.
  async exportMarkdown(cmd: {
    appSessionId: string;
    requestId: string;
    title?: string;
  }): Promise<void> {
    try {
      const summary = this.d.resolveSummary(cmd.appSessionId);
      const providerSessionId = summary?.providerSessionId ?? cmd.appSessionId;
      const appSessionId = summary?.appSessionId ?? cmd.appSessionId;
      const chain = resolveSessionChain(appSessionId, providerSessionId);
      const { events, olderCursor } = await loadSessionTranscriptWindow(appSessionId, chain, {
        limit: 100_000,
      });
      if (events.length === 0) throw new Error('No stored transcript for this chat.');
      const markdown = transcriptToMarkdown(events, {
        title: cmd.title ?? summary?.title ?? 'Chat export',
        providerSessionId,
        cwd: summary?.cwd,
        // The window caps at 100k events; an export missing older turns must
        // say so rather than read as the complete chat.
        ...(olderCursor !== undefined
          ? {
              note: 'This chat exceeds the 100,000-event export limit; only the most recent events are included.',
            }
          : {}),
      });
      this.d.emit({
        type: 'session.markdownExported',
        requestId: cmd.requestId,
        ok: true,
        markdown,
      });
    } catch (error) {
      // The raw error can carry internal paths; the renderer shows a generic
      // failure toast while the detail stays in the sidecar log.
      console.error(`Markdown export failed: ${errMsg(error)}`);
      this.d.emit({
        type: 'session.markdownExported',
        requestId: cmd.requestId,
        ok: false,
        message: 'Could not export this chat.',
      });
    }
  }

  forget(): void {
    this.savedChats.close();
    this.latestSearchRequestId = null;
  }
}

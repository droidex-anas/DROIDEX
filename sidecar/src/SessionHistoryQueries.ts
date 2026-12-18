import type {
  ClientCommand,
  DroidProfile,
  HistorySearchReply,
  NativeImportProvider,
  ServerEvent,
  SessionSummary,
} from '@droidex/protocol';
import { loadSessionTranscriptWindow, resolveSessionChain } from './history.js';
import { isHistorySearchUnavailableError } from './historySearchSchema.js';
import { errMsg } from './errors.js';
import {
  buildImportedProviderTranscript,
  listNativeSessions,
  locateNativeDroidSessionFile,
  writeImportedProviderTranscriptFile,
  type NativeSessionLookup,
  type NativeSessionSources,
} from './nativeSessionImport.js';
import type { SessionFileChange } from './sessionFileCache.js';
import type { SessionSummaryPatch } from './SessionRegistry.js';
import { transcriptToMarkdown } from './sessionMarkdown.js';

type Emit = (event: ServerEvent) => void;

export interface SessionHistoryQueriesDependencies {
  searchSessions: (query: string, isStale?: () => boolean) => Promise<HistorySearchReply>;
  resolveSummary: (appSessionId: string) => SessionSummary | undefined;
  whenBootReconciled: () => Promise<void>;
  nativeSessionLookup: () => NativeSessionLookup;
  indexSessionFiles: (change: SessionFileChange | null) => Promise<void>;
  updateStoredSummary: (
    id: string,
    patch: SessionSummaryPatch,
  ) => Promise<SessionSummary | undefined>;
  nativeSessionSources?: Partial<NativeSessionSources>;
  emit: Emit;
}

export class SessionHistoryQueries {
  // Newest sessions.search requestId; older in-flight scans check staleness
  // against this and stop early instead of finishing a discarded scan.
  private latestSearchRequestId: string | null = null;
  private readonly inFlightImports = new Map<string, Promise<void>>();

  constructor(private readonly d: SessionHistoryQueriesDependencies) {}

  async search(cmd: Extract<ClientCommand, { type: 'sessions.search' }>): Promise<void> {
    // Track the newest query so a superseded FTS query stops before
    // publishing results the renderer would discard by requestId anyway.
    this.latestSearchRequestId = cmd.requestId;
    const isStale = (): boolean => this.latestSearchRequestId !== cmd.requestId;
    try {
      const reply = await this.d.searchSessions(cmd.query, isStale);
      if (!isStale()) {
        this.d.emit({
          type: 'sessions.searchResults',
          requestId: cmd.requestId,
          results: reply.results,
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
      const sessions = await listNativeSessions(
        {
          ...(cmd.provider ? { provider: cmd.provider } : {}),
          ...(cmd.cwd ? { cwd: cmd.cwd } : {}),
          ...(cmd.query ? { query: cmd.query } : {}),
          ...(cmd.limit !== undefined ? { limit: cmd.limit } : {}),
          findExistingAppSessionId,
        },
        this.d.nativeSessionSources,
      );

      this.d.emit({
        type: 'sessions.nativeList',
        requestId: cmd.requestId,
        sessions,
      });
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

  async importNative(
    cmd: Extract<ClientCommand, { type: 'sessions.importNative' }>,
  ): Promise<void> {
    const key =
      cmd.provider === 'droid'
        ? `${cmd.provider}:${cmd.droidProfile ?? ''}:${cmd.nativeSessionId}`
        : `${cmd.provider}:${cmd.nativeSessionId}`;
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
      const existing = this.resolveExistingNativeSession(cmd);
      if (existing) {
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

  private async indexAndClaimImportedSession(
    providerSessionId: string,
    appSessionId: string,
    path: string,
    missingMessage: string,
  ): Promise<SessionSummary> {
    await this.d.indexSessionFiles({ providerSessionId, path });
    const stored = await this.d.updateStoredSummary(appSessionId, {});
    const session = this.d.resolveSummary(stored?.appSessionId ?? appSessionId);
    if (!session) throw new Error(missingMessage);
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
    const session = await this.indexAndClaimImportedSession(
      nativeSessionId,
      nativeSessionId,
      located.path,
      'This Droid session has no completed conversation to import.',
    );
    if (session.provider !== 'droid' || session.droidProfile !== droidProfile) {
      throw new Error('This Droid session belongs to a different profile.');
    }
    return { session };
  }

  private async importExternalNativeSession(
    provider: Exclude<NativeImportProvider, 'droid'>,
    nativeSessionId: string,
  ): Promise<{ session: SessionSummary; alreadyImported?: boolean }> {
    const transcript = await buildImportedProviderTranscript(
      { provider, nativeSessionId },
      this.d.nativeSessionSources,
    );
    const conflicting = this.d.resolveSummary(transcript.appSessionId);
    if (conflicting && conflicting.provider !== provider) {
      throw new Error('A session from another provider already uses this ID in DROIDEX.');
    }
    const written = await writeImportedProviderTranscriptFile(transcript);
    const session = await this.indexAndClaimImportedSession(
      transcript.providerSessionId,
      transcript.appSessionId,
      written.path,
      'The imported session could not be indexed.',
    );
    if (session.provider !== provider) {
      throw new Error('A session from another provider already uses this ID in DROIDEX.');
    }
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
    this.latestSearchRequestId = null;
  }
}

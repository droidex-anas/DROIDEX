import type {
  ChildSessionSummary,
  ServerEvent,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import {
  SessionTimeline,
  type SessionTimelineLoaders,
  type SessionTimelineRegistry,
} from '../SessionTimeline.js';

export interface SessionTimelineHarnessOptions {
  summaries?: SessionSummary[];
  resolveSummary?: SessionTimelineRegistry['resolveSummary'];
  liveAppSessionIds?: string[];
  childSessions?: ChildSessionSummary[];
  loaders?: Partial<SessionTimelineLoaders>;
  useProductionLoaders?: boolean;
  now?: () => number;
  onRecordEvent?: (event: TranscriptEvent) => void;
  streamingCoalesceMs?: number;
  streamingCoalesceMaxBytes?: number;
  liveSessionFile?: (providerSessionId: string) => string | undefined;
}

export function createSessionTimelineHarness(options: SessionTimelineHarnessOptions = {}) {
  const emitted: ServerEvent[] = [];
  const errors: Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>[] = [];
  const recorded: TranscriptEvent[] = [];
  const trace: string[] = [];
  const summaries = options.summaries ?? [];
  const liveAppSessionIds = new Set(options.liveAppSessionIds ?? []);
  const loaders: SessionTimelineLoaders = {
    list: () => [],
    hydrateMission: () => Promise.resolve({ progress: [], transcripts: [] }),
    resolveChain: (_appSessionId, providerSessionId) => [providerSessionId],
    transcriptWindow: () => Promise.resolve({ events: [] }),
    openTranscriptWindow: () => Promise.resolve({ events: [] }),
    ...options.loaders,
  };
  const registry: SessionTimelineRegistry = {
    resolveSummary:
      options.resolveSummary ??
      ((id) =>
        summaries.find(
          (summary) =>
            summary.appSessionId === id ||
            summary.providerSessionId === id ||
            summary.compactedFromProviderSessionIds?.includes(id),
        )),
    getLive: (id) => (liveAppSessionIds.has(id) ? true : undefined),
  };
  const timeline = new SessionTimeline({
    registry,
    history: {
      recordEvent: (event) => {
        trace.push(`record:${event.id}`);
        options.onRecordEvent?.(event);
        recorded.push(event);
      },
    },
    getChildSessions: () => options.childSessions ?? [],
    emit: (event) => {
      trace.push(`emit:${event.type}`);
      emitted.push(event);
    },
    emitError: (error) => {
      errors.push(error);
    },
    ...(options.useProductionLoaders ? {} : { loaders }),
    ...(options.now ? { now: options.now } : {}),
    ...(options.liveSessionFile ? { liveSessionFile: options.liveSessionFile } : {}),
    ...(options.streamingCoalesceMs !== undefined
      ? { streamingCoalesceMs: options.streamingCoalesceMs }
      : {}),
    ...(options.streamingCoalesceMaxBytes !== undefined
      ? { streamingCoalesceMaxBytes: options.streamingCoalesceMaxBytes }
      : {}),
  });
  return { emitted, errors, recorded, timeline, trace };
}

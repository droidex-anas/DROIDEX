import {
  HARNESSES,
  NATIVE_IMPORT_PROVIDERS,
  type DroidProfile,
  type NativeImportProvider,
  type NativeSessionCandidate,
  type NativeSessionExactLookup,
  type SessionSummary,
} from '@droidex/protocol';
import { bridge } from './bridge';

export interface NativeSessionListResponse {
  sessions: NativeSessionCandidate[];
  exactLookup?: NativeSessionExactLookup;
  /** Harnesses whose sessions are still to come. */
  stillReading?: NativeImportProvider[];
  /** Harnesses that could not be read. */
  unread?: NativeImportProvider[];
}

const importOrder = (provider: NativeImportProvider): number =>
  HARNESSES[provider].sessionImport.order;

/** The harnesses in the order the import names them. */
export const IMPORT_HARNESSES = [...NATIVE_IMPORT_PROVIDERS].sort(
  (left, right) => importOrder(left) - importOrder(right),
);

/** What a native session's app is called. */
export const nativeSourceLabel = (provider: NativeImportProvider): string =>
  HARNESSES[provider].sessionImport.label;

export const nativeSessionKey = (candidate: NativeSessionCandidate): string =>
  `${candidate.provider}:${candidate.droidProfile ?? 'main'}:${candidate.nativeSessionId}`;

export function formatCheckedHarnesses(providers: readonly NativeImportProvider[]): string {
  const ordered = IMPORT_HARNESSES.filter((provider) => providers.includes(provider));
  const list = ordered.length > 0 ? ordered : [...providers];
  const labels = list.map(nativeSourceLabel);
  const [first, second] = labels;
  if (!first) return 'any local harness';
  if (labels.length === 1) return first;
  if (labels.length === 2 && second) return `${first} or ${second}`;
  const last = labels[labels.length - 1] ?? '';
  return `${labels.slice(0, -1).join(', ')}, or ${last}`;
}

/** Resolves with the whole list. `onPart` gets what is there before every harness has answered. */
export const listNativeSessions = (
  options?: {
    provider?: NativeImportProvider;
    cwd?: string;
    query?: string;
    limit?: number;
  },
  onPart?: (part: NativeSessionListResponse) => void,
): Promise<NativeSessionListResponse> => {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const giveUpLater = () =>
      globalThis.setTimeout(() => {
        unsubscribe();
        reject(new Error('Timed out while scanning local harness sessions.'));
      }, 15_000);
    let timeout = giveUpLater();
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'error' && event.requestId === requestId) {
        globalThis.clearTimeout(timeout);
        unsubscribe();
        reject(
          event.code
            ? Object.assign(new Error(event.message), { code: event.code })
            : new Error(event.message),
        );
        return;
      }
      if (event.type !== 'sessions.nativeList' || event.requestId !== requestId) return;
      if (event.stillReading) {
        globalThis.clearTimeout(timeout);
        timeout = giveUpLater();
        onPart?.(event);
        return;
      }
      globalThis.clearTimeout(timeout);
      unsubscribe();
      resolve({
        sessions: event.sessions,
        ...(event.exactLookup ? { exactLookup: event.exactLookup } : {}),
        ...(event.unread ? { unread: event.unread } : {}),
      });
    });
    if (
      !bridge.sendIfConnected({
        type: 'sessions.listNative',
        requestId,
        ...(options?.provider ? { provider: options.provider } : {}),
        ...(options?.cwd ? { cwd: options.cwd } : {}),
        ...(options?.query ? { query: options.query } : {}),
        ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      })
    ) {
      globalThis.clearTimeout(timeout);
      unsubscribe();
      reject(new Error('Reconnect to DROIDEX before browsing local sessions.'));
    }
  });
};

export const importNativeSession = (input: {
  provider: NativeImportProvider;
  nativeSessionId: string;
  droidProfile?: DroidProfile;
}): Promise<{ session: SessionSummary; alreadyImported?: boolean }> => {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = globalThis.setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out while importing the session.'));
    }, 30_000);
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type === 'error' && event.requestId === requestId) {
        globalThis.clearTimeout(timeout);
        unsubscribe();
        reject(
          event.code
            ? Object.assign(new Error(event.message), { code: event.code })
            : new Error(event.message),
        );
        return;
      }
      if (event.type !== 'sessions.nativeImported' || event.requestId !== requestId) return;
      globalThis.clearTimeout(timeout);
      unsubscribe();
      if (event.ok) {
        resolve({
          session: event.session,
          ...(event.alreadyImported ? { alreadyImported: true } : {}),
        });
      } else {
        reject(new Error(event.message));
      }
    });
    if (
      !bridge.sendIfConnected({
        type: 'sessions.importNative',
        requestId,
        provider: input.provider,
        nativeSessionId: input.nativeSessionId,
        ...(input.droidProfile ? { droidProfile: input.droidProfile } : {}),
      })
    ) {
      globalThis.clearTimeout(timeout);
      unsubscribe();
      reject(new Error('Reconnect to DROIDEX before importing a session.'));
    }
  });
};

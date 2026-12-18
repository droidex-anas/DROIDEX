import type {
  DroidProfile,
  NativeImportProvider,
  NativeSessionCandidate,
  SessionSummary,
} from '@droidex/protocol';
import { bridge } from './bridge';

export const listNativeSessions = (options?: {
  provider?: NativeImportProvider;
  cwd?: string;
  query?: string;
  limit?: number;
}): Promise<NativeSessionCandidate[]> => {
  const requestId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timeout = globalThis.setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out while scanning local harness sessions.'));
    }, 15_000);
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
      globalThis.clearTimeout(timeout);
      unsubscribe();
      resolve(event.sessions);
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

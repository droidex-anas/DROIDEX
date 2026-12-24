import { useEffect, useRef, useState } from 'react';
import type { NativeSessionCandidate } from '@droidex/protocol';
import { importNativeSession, nativeSessionKey } from '../lib/nativeSessionImport';
import { toast } from '../lib/toast';
import { useStoreDispatch } from './useStore';

/**
 * Imports a session a palette found and opens it. Closing the palette first
 * lets the import finish without taking the user anywhere.
 */
export function useNativeSessionImport(
  isOpen: boolean,
  onOpened: () => void,
): { importingKey: string | null; startImport: (candidate: NativeSessionCandidate) => void } {
  const dispatch = useStoreDispatch();
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const wantedRef = useRef(isOpen);

  useEffect(() => {
    wantedRef.current = isOpen;
    return () => {
      wantedRef.current = false;
    };
  }, [isOpen]);

  const startImport = (candidate: NativeSessionCandidate) => {
    if (importingKey !== null) return;
    setImportingKey(nativeSessionKey(candidate));
    void importNativeSession({
      provider: candidate.provider,
      nativeSessionId: candidate.nativeSessionId,
      ...(candidate.droidProfile ? { droidProfile: candidate.droidProfile } : {}),
    })
      .then(({ session, alreadyImported }) => {
        if (session.cwd) dispatch({ type: 'ADD_WORKSPACE', cwd: session.cwd });
        dispatch({ type: 'SESSION_UPDATED', session });
        if (wantedRef.current) {
          dispatch({ type: 'SET_ACTIVE_SESSION', id: session.appSessionId });
          dispatch({ type: 'SELECT_CHILD', selection: null });
          onOpened();
        }
        if (!alreadyImported) toast.success(`Imported "${session.title}"`);
      })
      .catch((err: unknown) => {
        setImportingKey(null);
        const code =
          typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined;
        if (code === 'bridge.unsupported_command') return;
        toast.error(err instanceof Error ? err.message : 'Could not import this session.');
      });
  };

  return { importingKey, startImport };
}

import { useCallback, useEffect, useState } from 'react';
import { figmaTokenSaved, setFigmaToken } from '../lib/desktop';
import { toast } from '../lib/toast';

/**
 * Whether a Figma token is saved (null while main is asked) and a way to save
 * or remove one. The token goes straight to main, which keeps it encrypted;
 * the renderer only ever learns whether one is saved.
 */
export function useFigmaToken() {
  const [saved, setSaved] = useState<boolean | null>(null);

  useEffect(() => {
    let current = true;
    void figmaTokenSaved().then(
      (value) => {
        if (current) setSaved(value);
      },
      () => {
        if (!current) return;
        // The form stays usable: saving a new token replaces one that can't be read.
        setSaved(false);
        toast.error('Couldn’t read the saved Figma token. Save it again.');
      },
    );
    return () => {
      current = false;
    };
  }, []);

  /** Resolves false, having said why, when main could not keep it. */
  const save = useCallback(async (token: string): Promise<boolean> => {
    try {
      await setFigmaToken(token.trim());
      setSaved(token.trim() !== '');
      return true;
    } catch (error) {
      // Main's reason, such as a system with no keychain, says what to do.
      toast.error(`Couldn’t update the Figma token. ${saveFailure(error)}`);
      return false;
    }
  }, []);

  return { saved, save };
}

// Electron prefixes an IPC rejection with the channel it came through.
function saveFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'Try again.';
  return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

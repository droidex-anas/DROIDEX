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
        if (current) setSaved(false);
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
    } catch {
      toast.error('Couldn’t save the Figma token. Try again.');
      return false;
    }
  }, []);

  return { saved, save };
}

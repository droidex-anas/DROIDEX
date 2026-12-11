import { useEffect, useState } from 'react';
import { figmaTokenSaved, setFigmaToken } from '../lib/desktop';
import { toast } from '../lib/toast';
import { SettingRow } from './settingsKit';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Input } from './ui/Field';

const TOKEN_HELP =
  'Paste a Figma link on a canvas to import that frame. Make a personal access token in Figma under Settings › Security, with read access to file content.';

// The token goes straight to main, which keeps it encrypted; the renderer
// only ever learns whether one is saved.
export function FigmaTokenSetting() {
  const [saved, setSaved] = useState<boolean | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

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

  const save = async (token: string) => {
    setBusy(true);
    try {
      await setFigmaToken(token);
      setSaved(token.trim() !== '');
      setDraft('');
    } catch (error) {
      // Main's reason, such as a system with no keychain, says what to do.
      toast.error(`Couldn’t save the Figma token. ${saveFailure(error)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingRow label="Figma token" description={TOKEN_HELP}>
      {saved ? (
        <div className="flex shrink-0 items-center gap-2">
          <Badge tone="success">Saved</Badge>
          <Button size="sm" disabled={busy} onClick={() => void save('')}>
            Remove
          </Button>
        </div>
      ) : (
        <form
          className="flex shrink-0 items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim() !== '') void save(draft);
          }}
        >
          <Input
            variant="compact"
            type="password"
            autoComplete="off"
            aria-label="Figma personal access token"
            placeholder="figd_…"
            value={draft}
            disabled={saved === null || busy}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
            className="w-48"
          />
          <Button size="sm" type="submit" disabled={draft.trim() === '' || busy}>
            Save
          </Button>
        </form>
      )}
    </SettingRow>
  );
}

// Electron prefixes an IPC rejection with the channel it came through.
function saveFailure(error: unknown): string {
  if (!(error instanceof Error)) return '';
  return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

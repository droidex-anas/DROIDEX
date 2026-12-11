import { useState } from 'react';
import { ExternalLink } from '@droidex/icons';
import { useFigmaToken } from '../hooks/useFigmaToken';
import { openExternal } from '../lib/onboarding';
import { SettingRow } from './settingsKit';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Input } from './ui/Field';

const FIGMA_TOKEN_GUIDE = 'https://www.figma.com/developers/api#access-tokens';

const TOKEN_HELP =
  'Lets you import Figma frames onto a canvas. In Figma, open Settings › Security, generate a personal access token with read access to file content, and paste it here.';

/** Opens Figma's token guide in the browser. */
export function FigmaTokenGuideButton() {
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={ExternalLink}
      onClick={() => void openExternal(FIGMA_TOKEN_GUIDE)}
    >
      How to get a token
    </Button>
  );
}

export function FigmaTokenSetting() {
  const { saved, save } = useFigmaToken();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (token: string) => {
    setBusy(true);
    if (await save(token)) setDraft('');
    setBusy(false);
  };

  return (
    <SettingRow label="Figma access" description={TOKEN_HELP}>
      {saved ? (
        <div className="flex shrink-0 items-center gap-2">
          <Badge tone="success">Connected</Badge>
          <Button
            size="sm"
            variant="danger"
            loading={busy}
            disabled={busy}
            onClick={() => void submit('')}
          >
            Disconnect
          </Button>
        </div>
      ) : (
        <div className="flex shrink-0 flex-col items-end gap-1">
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.trim() !== '') void submit(draft);
            }}
          >
            <Input
              variant="compact"
              type="password"
              autoComplete="off"
              spellCheck={false}
              aria-label="Figma personal access token"
              placeholder="figd_…"
              value={draft}
              disabled={saved === null || busy}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              className="w-48"
            />
            <Button
              size="sm"
              variant="primary"
              type="submit"
              loading={busy}
              disabled={draft.trim() === '' || busy}
            >
              Connect
            </Button>
          </form>
          <FigmaTokenGuideButton />
        </div>
      )}
    </SettingRow>
  );
}

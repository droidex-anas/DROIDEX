import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Ellipsis } from '@droidex/icons';
import { Switch } from '../../components/Switch';
import { SettingRow } from '../../components/settingsKit';
import { useVaultAction } from '../../components/secrets/useVaultAction';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Menu } from '../../components/ui/Menu';
import { SectionHeader } from '../../components/ui/SectionHeader';
import type { SavedLogin } from '../../lib/desktopContract';
import { browserSignIns } from '../../lib/signIns';
import { AddLoginDialog } from './AddLoginDialog';
import { BrowserProfilesSettings } from './BrowserProfilesSettings';
import { SiteIcon } from './SiteIcon';

interface Loaded {
  logins: SavedLogin[];
  offers: boolean;
}

/** Settings › Passwords & keys: what DROIDEX's own browser signs in with. */
export function BrowserSignInsSettings() {
  const [signIns] = useState(browserSignIns);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const { busy, error, run } = useVaultAction<string>();

  const refresh = useCallback(async () => {
    if (!signIns) return;
    const saved = await signIns.logins();
    setUnreadable(!saved.ok);
    if (saved.ok) setLoaded(saved.value);
  }, [signIns]);

  useEffect(() => {
    refresh().catch(() => {
      setUnreadable(true);
    });
  }, [refresh]);

  if (!signIns || (!loaded && !unreadable)) return null;
  if (!loaded)
    return (
      <p className="mt-10 text-caption text-danger" role="alert">
        Your website logins could not be read. Restart DROIDEX and try again.
      </p>
    );

  const change = async (...args: Parameters<typeof run>) => {
    await run(...args);
    await refresh();
  };

  return (
    <>
      <section className="mt-10">
        <SectionHeader
          title="Website logins"
          description="DROIDEX fills these in on sign-in pages. Agents ask you first and don’t see the password."
          action={
            <Button
              size="sm"
              onClick={() => {
                setIsAddOpen(true);
              }}
            >
              Add login
            </Button>
          }
        />
        <Card>
          {loaded.logins.map((login) => (
            <LoginRow
              key={login.origin}
              login={login}
              busy={busy !== null}
              onAlways={(always) =>
                void change(login.origin, () => signIns.setAlways({ origin: login.origin, always }))
              }
              onDelete={() =>
                void change(login.origin, () => signIns.removeLogin({ origin: login.origin }))
              }
            />
          ))}
          <SettingRow
            label="Offer to save logins"
            description="When you sign in on a page yourself."
          >
            <Switch
              label="Offer to save logins"
              checked={loaded.offers}
              disabled={busy !== null}
              onChange={(enabled) => void change('offers', () => signIns.setOffers({ enabled }))}
            />
          </SettingRow>
        </Card>
        {error && (
          <p className="mt-2 text-caption text-danger" role="alert">
            {error}
          </p>
        )}
      </section>

      <BrowserProfilesSettings />

      <AnimatePresence>
        {isAddOpen && (
          <AddLoginDialog
            onAdd={(login) => signIns.addLogin(login)}
            onClose={() => {
              setIsAddOpen(false);
              void refresh();
            }}
          />
        )}
      </AnimatePresence>
    </>
  );
}

function LoginRow({
  login,
  busy,
  onAlways,
  onDelete,
}: {
  login: SavedLogin;
  busy: boolean;
  onAlways: (always: boolean) => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const { host } = new URL(login.origin);
  return (
    <SettingRow
      icon={<SiteIcon site={host} />}
      label={host}
      description={[
        login.username,
        login.always ? 'agents use it without asking' : 'asks each time',
      ]
        .filter(Boolean)
        .join(' · ')}
    >
      <Button
        ref={moreRef}
        variant="ghost"
        size="sm"
        icon={Ellipsis}
        disabled={busy}
        aria-label={`More for ${host}`}
        aria-expanded={open}
        onClick={() => {
          setOpen((current) => !current);
        }}
      />
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={moreRef}
        label={host}
      >
        <Menu.Item
          onSelect={() => {
            onAlways(!login.always);
          }}
        >
          {login.always ? 'Ask each time' : 'Always allow agents'}
        </Menu.Item>
        <Menu.Divider />
        <Menu.Item danger onSelect={onDelete}>
          Delete
        </Menu.Item>
      </Menu>
    </SettingRow>
  );
}

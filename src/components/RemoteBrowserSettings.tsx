import { useEffect, useRef, useState } from 'react';
import { remoteBrowser } from '../lib/desktop';
import type { RemoteHomeScreen, RemoteNotificationState } from '../lib/desktopContract';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { Dialog, DialogActions, DialogTitle } from './ui/Dialog';
import { PageHeader } from './ui/Page';
import { SectionHeader } from './ui/SectionHeader';
import { StatusText } from './ui/StatusText';

const NOTIFICATION_HINT: Record<RemoteNotificationState, string> = {
  on: 'Your laptop pings this browser when an agent needs you.',
  off: 'Get a ping when an agent needs you, even with this page closed.',
  unsupported: 'This browser cannot receive notifications.',
  'needs-home-screen': 'On iPhone and iPad, use Share → Add to Home Screen, then open it there.',
  'not-remembered': 'Your laptop trusts this browser for one connection only.',
};

// Your laptop can trust a browser for a single connection, which leaves no expiry to show.
function trustLabel(trustedUntil: number): string {
  if (trustedUntil <= Date.now()) return 'Trusted for this connection only';
  const until = new Date(trustedUntil).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  return `Trusted until ${until}`;
}

/** Settings → Connections inside a paired browser: this browser's own pairing. */
export function RemoteBrowserSettings() {
  const controls = remoteBrowser();
  const [notifications, setNotifications] = useState<RemoteNotificationState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmingForget, setConfirmingForget] = useState(false);
  const [homeScreen, setHomeScreen] = useState<RemoteHomeScreen>(
    () => controls?.homeScreen() ?? 'unavailable',
  );
  const [linkCopied, setLinkCopied] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!linkCopied) return;
    const timer = window.setTimeout(() => {
      setLinkCopied(false);
    }, 1200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [linkCopied]);

  useEffect(() => {
    if (!controls) return;
    let disposed = false;
    void controls.notifications().then(
      (state) => {
        if (!disposed) setNotifications(state);
      },
      (reason: unknown) => {
        if (!disposed) setError(reason instanceof Error ? reason.message : String(reason));
      },
    );
    return () => {
      disposed = true;
    };
  }, [controls]);

  if (!controls) return null;
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };
  const closeForget = () => {
    setConfirmingForget(false);
  };
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Connections" description="This browser runs DROIDEX from your laptop." />
      {error !== '' && !confirmingForget && (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      )}

      <Card>
        <SettingRow
          label={`@${controls.handle}`}
          description={`${trustLabel(controls.trustedUntil())}. End-to-end encrypted.`}
          switchControl
        >
          <StatusText>Paired</StatusText>
        </SettingRow>
      </Card>

      <section className="flex flex-col gap-3">
        <SectionHeader title="This device" />
        <Card>
          <SettingRow
            switchControl
            label="Notifications"
            description={notifications ? NOTIFICATION_HINT[notifications] : 'Checking…'}
          >
            {(notifications === 'on' || notifications === 'off') && (
              <Switch
                label="Notifications"
                checked={notifications === 'on'}
                disabled={busy}
                onChange={(enabled) => {
                  void run(async () => {
                    setNotifications(await controls.setNotifications(enabled));
                  });
                }}
              />
            )}
          </SettingRow>
          {homeScreen === 'prompt' && (
            <SettingRow
              label="Install on Home Screen"
              description="Open DROIDEX full screen from your Home Screen, like an app."
            >
              <Button
                disabled={busy}
                onClick={() => {
                  void run(async () => {
                    setHomeScreen(await controls.installHomeScreen());
                  });
                }}
              >
                Install
              </Button>
            </SettingRow>
          )}
          {homeScreen === 'share-sheet' && (
            <SettingRow
              label="Add to Home Screen"
              description="In Safari, tap Share, then Add to Home Screen. The app pairs once on its own: copy this link, open the app and paste it there."
            >
              <Button
                disabled={busy}
                onClick={() => {
                  void run(async () => {
                    await controls.copyPairingLink();
                    setLinkCopied(true);
                  });
                }}
              >
                {linkCopied ? 'Copied' : 'Copy pairing link'}
              </Button>
            </SettingRow>
          )}
        </Card>
      </section>

      <Card>
        <SettingRow
          label="Forget this browser"
          description="Removes this browser’s key. Pair it again from your laptop to come back."
        >
          <Button
            variant="danger"
            onClick={() => {
              setConfirmingForget(true);
            }}
          >
            Forget…
          </Button>
        </SettingRow>
      </Card>

      {confirmingForget && (
        <Dialog
          role="alertdialog"
          onClose={closeForget}
          dismissible={!busy}
          initialFocusRef={cancelRef}
          aria-describedby="remote-forget-description"
        >
          <DialogTitle>Forget this browser?</DialogTitle>
          <p id="remote-forget-description" className="mt-3 text-body text-secondary">
            This browser’s key is deleted and the connection closes. To come back, pair it again
            from Settings → Connections on your laptop.
          </p>
          {error && (
            <p role="alert" className="mt-3 text-label text-danger">
              {error}
            </p>
          )}
          <DialogActions>
            <Button ref={cancelRef} variant="ghost" disabled={busy} onClick={closeForget}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={busy}
              disabled={busy}
              onClick={() => void run(() => controls.forget())}
            >
              Forget browser
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </div>
  );
}

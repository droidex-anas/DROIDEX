import { useEffect, useState } from 'react';
import type { MacPermission } from '../../lib/desktopContract';
import { relaunchApp } from '../../lib/onboarding';
import { AppLevels } from './AppLevels';
import { SimulatorFolders } from './SimulatorFolders';
import { SettingFold, SettingRow } from '../settingsKit';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { PageHeader } from '../ui/Page';
import { SectionHeader } from '../ui/SectionHeader';

const PERMISSIONS: { name: MacPermission; label: string; description: string }[] = [
  {
    name: 'accessibility',
    label: 'Accessibility',
    description: 'Lets agents read what is in an app’s window and click or type there.',
  },
  {
    name: 'screenRecording',
    label: 'Screen Recording',
    description:
      'Lets agents take screenshots of apps. macOS applies it after DROIDEX is restarted.',
  },
  {
    name: 'fullDiskAccess',
    label: 'Full Disk Access',
    description:
      'Lets agents open files anywhere on this Mac without macOS asking each time. If DROIDEX is not in the list, add it with the + button.',
  },
];

export function ComputerUseSettings() {
  return (
    <div>
      <PageHeader
        title="Computer use"
        description="Lets agents work in your other apps, in the background, without taking your pointer."
      />
      <MacPermissions />
      <AppLevels />
      <SimulatorFolders />
    </div>
  );
}

function MacPermissions() {
  const [status, setStatus] = useState<Record<MacPermission, boolean> | null>(null);
  const [error, setError] = useState('');
  const [choice, setChoice] = useState<boolean | null>(null);
  const permissions = window.droidex?.macPermissions;

  // Permissions change in System Settings, so coming back is the moment to look.
  useEffect(() => {
    if (!permissions) return;
    let active = true;
    const refresh = () => {
      permissions.status().then(
        (next) => {
          if (!active) return;
          setStatus(next);
          setError('');
        },
        () => {
          if (active) setError('Could not check the macOS permissions.');
        },
      );
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, [permissions]);

  if (!permissions) return null;

  const allow = (name: MacPermission) => {
    setError('');
    permissions.request(name).catch(() => {
      setError('Could not ask macOS for this permission. Try again.');
    });
  };

  const working = PERMISSIONS.filter(({ name }) => status?.[name]).length;
  const allWork = working === PERMISSIONS.length;
  // Nothing to do here once they all work, so the list folds itself away.
  const open = choice ?? (status !== null && !allWork);
  return (
    <>
      <SectionHeader title="macOS permissions" />
      <Card>
        <SettingFold
          label={allWork ? 'DROIDEX has every permission it needs' : 'What macOS lets DROIDEX do'}
          summary={status && `${String(working)} of ${String(PERMISSIONS.length)} working`}
          open={open}
          onToggle={() => {
            setChoice(!open);
          }}
        >
          {PERMISSIONS.map(({ name, label, description }) => (
            <SettingRow key={name} label={label} description={description}>
              {status?.[name] === false && (
                <div className="flex gap-2">
                  {name === 'screenRecording' && (
                    <Button variant="ghost" size="sm" onClick={() => void relaunchApp()}>
                      Restart DROIDEX
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={() => {
                      allow(name);
                    }}
                  >
                    Allow
                  </Button>
                </div>
              )}
            </SettingRow>
          ))}
          <p className="px-4 pb-3.5 text-pretty text-caption text-muted">
            DROIDEX tests each one when you open this page, so this can differ from the switches in
            System Settings.
          </p>
        </SettingFold>
      </Card>
      {error && (
        <p role="alert" className="mt-3 text-body text-danger">
          {error}
        </p>
      )}
    </>
  );
}

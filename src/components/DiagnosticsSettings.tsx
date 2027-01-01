import { useEffect, useState } from 'react';
import { getAutomaticDiagnostics, setAutomaticDiagnostics } from '../lib/rendererDiagnostics';
import { PageHeader } from './ui/Page';
import { Switch } from './Switch';
import { Card } from './ui/Card';
import { SectionHeader } from './ui/SectionHeader';

interface Preference {
  enabled: boolean;
  isLoading: boolean;
  error: string;
  update: (next: boolean) => void;
}

function usePreference(
  load: () => Promise<{ enabled: boolean }>,
  save: (enabled: boolean) => Promise<{ enabled: boolean }>,
  subject: string,
): Preference {
  const [enabled, setEnabled] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void load()
      .then((preference) => {
        if (active) setEnabled(preference.enabled);
      })
      .catch(() => {
        if (active) setError(`Could not load the ${subject} preference.`);
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
    // The loader and saver are module functions, stable across renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- module loader and saver functions are stable
  }, []);

  const update = (next: boolean) => {
    setIsLoading(true);
    setError('');
    void save(next)
      .then((preference) => {
        setEnabled(preference.enabled);
      })
      .catch(() => {
        setError(`Could not save the ${subject} preference. Try again.`);
      })
      .finally(() => {
        setIsLoading(false);
      });
  };

  return { enabled, isLoading, error, update };
}

// Outside the desktop app nothing is counted, so the switch reads as off.
const getUsageAnalytics = async () =>
  (await window.droidex?.getUsageAnalytics()) ?? { enabled: false };
const setUsageAnalytics = async (enabled: boolean) =>
  (await window.droidex?.setUsageAnalytics(enabled)) ?? { enabled: false };

export function DiagnosticsSettings() {
  const diagnostics = usePreference(
    getAutomaticDiagnostics,
    setAutomaticDiagnostics,
    'diagnostics',
  );
  const analytics = usePreference(getUsageAnalytics, setUsageAnalytics, 'usage analytics');

  return (
    <div>
      <PageHeader
        title="Privacy & diagnostics"
        description="Control what DROIDEX sends about itself: crash reports and a daily count of who uses it."
      />

      <SectionHeader title="Automatic diagnostics" />
      <Card>
        <div className="flex items-start justify-between gap-6 px-4 py-4">
          <div className="min-w-0">
            <div className="text-body text-primary">Crash reports and Release Health</div>
            <p className="mt-1 max-w-xl text-body text-muted">
              Sends app version, runtime and device context, crash stacks, native crash dumps, and
              the same random IDs as the daily count below. Crash material can contain incidental
              sensitive data. It does not intentionally attach account identity as structured data.
              A minidump can still contain incidental account or credential data and is not used for
              feature analytics.
            </p>
          </div>
          <Switch
            label="Automatic crash reports and Release Health"
            checked={diagnostics.enabled}
            disabled={diagnostics.isLoading}
            onChange={(value) => {
              diagnostics.update(value);
            }}
          />
        </div>
      </Card>

      <p className="mt-3 text-body text-muted">
        Changes apply immediately. Turning it off stops automatic reporting, and deletes the stored
        IDs unless the daily count still uses them. Reports you explicitly submit through{' '}
        <span className="font-medium">/bug</span> or <span className="font-medium">/feedback</span>{' '}
        are still sent when you choose Submit, with an ID made for that one report.
      </p>
      {diagnostics.error && (
        <p role="alert" className="mt-3 text-body text-danger">
          {diagnostics.error}
        </p>
      )}

      <SectionHeader title="Anonymous usage analytics" className="mt-8" />
      <Card>
        <div className="flex items-start justify-between gap-6 px-4 py-4">
          <div className="min-w-0">
            <div className="text-body text-primary">Count this PC</div>
            <p className="mt-1 max-w-xl text-body text-muted">
              Tells DROIDEX once a day that the app was used, so it knows how many people use it. It
              sends a random user ID, a random ID for this PC, how many PCs are linked to it, the
              app version, your platform and architecture, and whether this is a new installation.
              It never sends your name, email, prompts, messages, file contents, repository names,
              or paths, and the IDs are not derived from your device or account. The counting
              service, PostHog, sees the IP address the connection comes from, and is told not to
              look up a location from it. Released builds only.
            </p>
          </div>
          <Switch
            label="Anonymous usage analytics"
            checked={analytics.enabled}
            disabled={analytics.isLoading}
            onChange={(value) => {
              analytics.update(value);
            }}
          />
        </div>
      </Card>

      <p className="mt-3 text-body text-muted">
        Turning it off stops the counting and deletes the stored IDs. Crash reports, if they are on,
        go on with new ones. Turning it back on counts you as a new user.
      </p>
      {analytics.error && (
        <p role="alert" className="mt-3 text-body text-danger">
          {analytics.error}
        </p>
      )}
    </div>
  );
}

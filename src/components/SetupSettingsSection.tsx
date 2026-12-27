import { useEffect, useState } from 'react';
import { useOnboarding } from '../hooks/useOnboarding';
import { isRemoteClient } from '../lib/desktop';
import { getAppVersion } from '../lib/onboarding';
import {
  appUpdateLabel,
  checkForAppUpdate,
  useAppUpdate,
  type AppUpdateCheckResult,
} from '../lib/appUpdate';
import { AppUpdateButton } from './AppUpdateButton';
import { Switch } from './Switch';
import { HarnessCliSettings } from './HarnessCliSettings';
import { SettingRow } from './settingsKit';
import { Button } from './ui/Button';
import { PageHeader } from './ui/Page';
import { Card } from './ui/Card';
import { SectionHeader } from './ui/SectionHeader';

export function SetupSettingsSection({ onClose }: { onClose: () => void }) {
  const onboard = useOnboarding();
  const { env, onboarding, installing } = onboard;
  const [appVersion, setAppVersion] = useState('');
  const update = useAppUpdate();
  const [checkResult, setCheckResult] = useState<AppUpdateCheckResult | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    void getAppVersion().then(setAppVersion);
  }, []);

  const cliAuto = onboarding?.cliAutoUpdate ?? true;
  const appAuto = onboarding?.appAutoUpdate ?? true;
  const signedIn = Boolean(env?.auth.loginPresent) || Boolean(env?.auth.apiKeyConfigured);

  const runCheck = async () => {
    setChecking(true);
    setCheckResult(await checkForAppUpdate(appAuto));
    setChecking(false);
  };

  const hasUpdate = update !== null && update.status !== 'idle';
  let updateStatus = `Installed v${appVersion}`;
  if (hasUpdate) {
    updateStatus = appUpdateLabel(update);
    if (update.status === 'available') updateStatus = `${update.version} is available`;
    else if (update.status === 'downloading') updateStatus += `, ${String(update.percent)}%`;
    else if (update.status === 'failed') updateStatus += `. ${update.error}`;
  } else if (checkResult === 'failed') updateStatus = "Couldn't check for updates";
  else if (checkResult === 'current') updateStatus = `v${appVersion} is up to date`;

  return (
    <div>
      <PageHeader
        title="Setup & updates"
        description="Manage the Droid, Claude Code, and Codex CLIs, your sign-in, and app updates."
      />

      <SectionHeader title="Droid CLI" />
      <Card className="mb-8">
        <SettingRow
          label="CLI status"
          description={env?.cli.present ? env.cli.path : 'Not detected on this machine.'}
        >
          <div className="flex items-center gap-2">
            <span className="text-body tabular-nums text-muted">
              {env?.cli.present ? (env.cli.version ?? 'Installed') : 'Missing'}
            </span>
            <Button
              size="sm"
              onClick={() => {
                onboard.update(onboarding?.installChannel);
              }}
              disabled={!!installing || !env?.cli.present}
            >
              {installing === 'update' ? 'Updating…' : 'Update'}
            </Button>
          </div>
        </SettingRow>
        <SettingRow
          switchControl
          label="Keep the CLI up to date"
          description="Updates silently on launch."
        >
          <Switch
            label="Keep the CLI up to date"
            checked={cliAuto}
            onChange={(v) => void onboard.patch({ cliAutoUpdate: v })}
          />
        </SettingRow>
        <SettingRow
          label="Sign-in"
          description={
            signedIn
              ? 'Connected to Factory.'
              : env?.cli.present
                ? 'Sign in so models can run.'
                : 'Install the Droid CLI before signing in.'
          }
        >
          {!signedIn && (
            <Button
              size="sm"
              onClick={onboard.refreshEnv}
              disabled={!env?.cli.present}
              title={env?.cli.present ? undefined : 'The Droid CLI must be installed first.'}
            >
              Refresh status
            </Button>
          )}
        </SettingRow>
      </Card>

      <SectionHeader title="Agent CLIs" />
      <HarnessCliSettings
        autoUpdate={onboarding?.harnessCliAutoUpdate ?? true}
        onAutoUpdateChange={(enabled) => void onboard.patch({ harnessCliAutoUpdate: enabled })}
      />

      <SectionHeader title="DROIDEX app" />
      <Card className="mb-8">
        <SettingRow
          label={hasUpdate ? 'New version' : 'Current version'}
          description={updateStatus}
        >
          {hasUpdate && <AppUpdateButton update={update} />}
          {/* A phone shows the laptop's version, and only the laptop can update it. */}
          {!hasUpdate && !isRemoteClient() && (
            <Button
              size="sm"
              onClick={() => {
                void runCheck();
              }}
              disabled={checking}
            >
              {checking ? 'Checking…' : 'Check for updates'}
            </Button>
          )}
        </SettingRow>
        <SettingRow
          switchControl
          label="Keep DROIDEX up to date"
          description="Downloads new versions in the background. They install when you restart or quit."
        >
          <Switch
            label="Keep DROIDEX up to date"
            checked={appAuto}
            onChange={(v) => void onboard.patch({ appAutoUpdate: v })}
          />
        </SettingRow>
      </Card>

      <SectionHeader title="Onboarding" />
      <Card>
        <SettingRow label="Run setup again" description="Re-open the first-run setup tour.">
          <Button
            size="sm"
            onClick={() => {
              window.dispatchEvent(new CustomEvent('droid:open-onboarding'));
              onClose();
            }}
          >
            Run setup
          </Button>
        </SettingRow>
      </Card>
    </div>
  );
}

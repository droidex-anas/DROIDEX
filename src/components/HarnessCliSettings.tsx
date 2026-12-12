import { useEffect } from 'react';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../features/providers/providerIdentity';
import { useHarnessClis } from '../hooks/useHarnessClis';
import { useStoreSelector } from '../hooks/useStore';
import { refreshProviders, updateHarnessCli } from '../lib/commands';
import type { HarnessCliState, HarnessInstallSource } from '@droidex/protocol';
import { ModelIcon } from './ModelIcon';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { Button } from './ui/Button';
import { Card } from './ui/Card';

const SOURCE_LABELS: Record<HarnessInstallSource, string> = {
  homebrew: 'Homebrew',
  npm: 'npm',
  native: 'Native installer',
  chatgpt: 'Bundled with ChatGPT, which updates it',
};

type InstalledHarnessCli = Extract<HarnessCliState, { installed: true }>;

/**
 * Agent CLIs ready on this machine. Each updates through whichever installer
 * owns its binary, detected from where the binary lives.
 */
export function HarnessCliSettings({
  autoUpdate,
  onAutoUpdateChange,
}: {
  autoUpdate: boolean;
  onAutoUpdateChange: (enabled: boolean) => void;
}) {
  const clis = useHarnessClis();
  const statuses = useStoreSelector((state) => state.providerStatuses);

  // Opening these settings is explicit refresh intent after external CLI setup.
  useEffect(() => {
    refreshProviders();
  }, []);
  const rows =
    clis?.filter(
      (cli): cli is InstalledHarnessCli =>
        cli.installed &&
        statuses.find((status) => status.provider === cli.provider)?.readiness === 'ready',
    ) ?? [];

  return (
    <Card className="mb-8">
      {clis === null ? (
        <SettingRow label="Agent CLIs" description="Detecting installed CLIs…">
          <span />
        </SettingRow>
      ) : (
        rows.map((cli) => <HarnessCliRow key={cli.provider} cli={cli} />)
      )}
      <SettingRow
        label="Keep agent CLIs up to date"
        description="Updates installed CLIs on launch."
      >
        <Switch
          label="Keep agent CLIs up to date"
          checked={autoUpdate}
          onChange={onAutoUpdateChange}
        />
      </SettingRow>
    </Card>
  );
}

function HarnessCliRow({ cli }: { cli: InstalledHarnessCli }) {
  const label = (
    <span className="inline-flex items-center gap-2">
      <ModelIcon provider={PROVIDER_MARKS[cli.provider]} size={15} />
      {PROVIDER_LABELS[cli.provider]}
    </span>
  );
  return (
    <SettingRow
      label={label}
      description={
        <>
          <span className="block truncate" title={cli.path}>
            {SOURCE_LABELS[cli.source]} · {cli.path}
          </span>
          {cli.updateError && (
            <span className="block truncate text-danger" title={cli.updateError}>
              Update failed: {cli.updateError}
            </span>
          )}
        </>
      }
    >
      <div className="flex shrink-0 items-center gap-2">
        <span className="text-body tabular-nums text-muted">{cli.version ?? 'installed'}</span>
        {cli.updatable !== false && (
          <Button
            size="sm"
            onClick={() => {
              updateHarnessCli(cli.provider);
            }}
            disabled={cli.updating}
          >
            {cli.updating ? 'Updating…' : 'Update'}
          </Button>
        )}
      </div>
    </SettingRow>
  );
}

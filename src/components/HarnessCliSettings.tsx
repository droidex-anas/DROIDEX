import { useState } from 'react';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerEnabled,
} from '../features/providers/providerIdentity';
import { useEnabledAgents } from '../features/providers/useEnabledAgents';
import { useHarnessClis } from '../hooks/useHarnessClis';
import { useStoreSelector } from '../hooks/useStore';
import { updateHarnessCli } from '../lib/commands';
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
 * Installed agent CLIs, with setup and repair rows collapsed until requested.
 * Each updates through whichever installer owns its binary.
 */
export function HarnessCliSettings({
  autoUpdate,
  onAutoUpdateChange,
}: {
  autoUpdate: boolean;
  onAutoUpdateChange: (enabled: boolean) => void;
}) {
  const clis = useHarnessClis({ refreshReadiness: true });
  const enabledAgents = useEnabledAgents();
  const statuses = useStoreSelector((state) => state.providerStatuses);
  const [showNotReady, setShowNotReady] = useState(false);

  const installed =
    clis?.filter(
      (cli): cli is InstalledHarnessCli =>
        cli.installed && providerEnabled(cli.provider, enabledAgents),
    ) ?? [];
  const readyRows = installed.filter(
    (cli) => statuses.find((status) => status.provider === cli.provider)?.readiness === 'ready',
  );
  const hiddenCount = installed.length - readyRows.length;
  const rows = showNotReady ? installed : readyRows;

  return (
    <Card className="mb-8">
      {clis === null ? (
        <SettingRow label="Agent CLIs" description="Detecting installed CLIs…">
          <span />
        </SettingRow>
      ) : (
        rows.map((cli) => <HarnessCliRow key={cli.provider} cli={cli} />)
      )}
      {clis !== null && hiddenCount > 0 && (
        <SettingRow
          label="CLIs that are not ready"
          description="Installed CLIs that still need setup, repair, or an update."
        >
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={showNotReady}
            onClick={() => {
              setShowNotReady((value) => !value);
            }}
          >
            {showNotReady ? 'Hide' : `Show ${String(hiddenCount)}`}
          </Button>
        </SettingRow>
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
        {cli.updatable && (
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

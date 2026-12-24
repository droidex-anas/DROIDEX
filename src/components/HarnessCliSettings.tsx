import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  PROVIDER_SIGN_IN_COMMANDS,
} from '../features/providers/providerIdentity';
import { useHarnessClis } from '../hooks/useHarnessClis';
import { useStoreSelector } from '../hooks/useStore';
import { updateHarnessCli } from '../lib/commands';
import type {
  HarnessCliProvider,
  HarnessCliState,
  HarnessInstallSource,
  ProviderStatus,
} from '@droidex/protocol';
import { ModelIcon } from './ModelIcon';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { StatusText } from './ui/StatusText';
import { Button } from './ui/Button';
import { Card } from './ui/Card';

const SOURCE_LABELS: Record<HarnessInstallSource, string> = {
  homebrew: 'Homebrew',
  npm: 'npm',
  native: 'Native installer',
  chatgpt: 'Bundled with ChatGPT, which updates it',
};

const HARNESS_CLIS: readonly HarnessCliProvider[] = ['claude', 'codex', 'devin', 'opencode'];

/**
 * Agent CLIs installed on this machine. Each updates through
 * whichever installer owns its binary, detected from where the binary lives.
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

  return (
    <Card className="mb-8">
      {clis === null
        ? // One row for each, as tall as it will be, so the page below stays put.
          HARNESS_CLIS.map((provider) => (
            <SettingRow
              key={provider}
              label={<HarnessLabel provider={provider} />}
              description="Checking this machine…"
            />
          ))
        : clis.map((cli) => (
            <HarnessCliRow
              key={cli.provider}
              cli={cli}
              status={statuses.find((entry) => entry.provider === cli.provider)}
            />
          ))}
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

function HarnessLabel({ provider }: { provider: HarnessCliProvider }) {
  return (
    <span className="inline-flex items-center gap-2">
      <ModelIcon provider={PROVIDER_MARKS[provider]} size={15} />
      {PROVIDER_LABELS[provider]}
    </span>
  );
}

function HarnessCliRow({ cli, status }: { cli: HarnessCliState; status?: ProviderStatus }) {
  const label = <HarnessLabel provider={cli.provider} />;
  if (!cli.installed) {
    return (
      <SettingRow label={label} description="Not detected on this machine.">
        <span className="text-body text-muted">Missing</span>
      </SettingRow>
    );
  }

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
        <span className="text-body tabular-nums text-muted">{cli.version ?? 'Installed'}</span>
        {status?.readiness === 'ready' && <SignInStatus provider={cli.provider} status={status} />}
        {cli.source !== 'chatgpt' && (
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

// Claude and Codex can use a gateway without a CLI login. Devin's ready probe
// already confirms its CLI login, even when it supplies no account label.
function SignInStatus({
  provider,
  status,
}: {
  provider: HarnessCliProvider;
  status: ProviderStatus;
}) {
  if (status.accountLabel || (provider === 'devin' && status.readiness === 'ready')) {
    return <StatusText title={status.accountLabel ?? 'Devin CLI login'}>Signed in</StatusText>;
  }
  return (
    <StatusText title={`Run \`${PROVIDER_SIGN_IN_COMMANDS[provider]}\` in a terminal to sign in.`}>
      Not signed in
    </StatusText>
  );
}

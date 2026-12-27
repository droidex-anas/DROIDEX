import { useState } from 'react';
import {
  catalogModel,
  type LibrarySnapshot,
  type MemoryEntry,
  type MemoryLearningState,
  type MemoryTidyState,
  type ProviderKind,
} from '@droidex/protocol';
import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Select, type SelectOption } from '../../components/ui/Select';
import { Tooltip } from '../../components/ui/Tooltip';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import { PROVIDER_LABELS, providerModelCatalog } from '../providers/providerIdentity';
import { configureMemoryTidy, runMemoryTidy } from './libraryClient';
import { formatRelativeTime } from './libraryFormat';
import { MemoryLearningRow } from './MemoryLearningRow';

const PROVIDERS = Object.keys(PROVIDER_LABELS) as ProviderKind[];

/** A tidy-up needs at least two entries agents wrote; fewer leaves nothing to merge. */
function canTidy(memories: readonly MemoryEntry[]): boolean {
  let count = 0;
  for (const entry of memories) {
    if (entry.status === 'active' && entry.sourceKind === 'agent' && !entry.personal) count += 1;
    if (count === 2) return true;
  }
  return false;
}

function useTidyRun(onSnapshot: (snapshot: LibrarySnapshot) => void) {
  const [running, setRunning] = useState(false);
  const run = () => {
    setRunning(true);
    runMemoryTidy()
      .then((snapshot) => {
        onSnapshot(snapshot);
        toast.success('Tidy-up started in a new chat. Its changes appear under Changed by agents.');
      })
      .catch((cause: unknown) => {
        toast.error(cause instanceof Error ? cause.message : 'Could not start the tidy-up.');
      })
      .finally(() => {
        setRunning(false);
      });
  };
  return { running, run };
}

const TIDY_TOOLTIP =
  'Merge duplicates and retire stale entries among the memories agents wrote. Every change can be undone.';

/** The quiet action beside the memory search; absent until there is something to tidy. */
export function MemoryTidyButton({
  memories,
  onSnapshot,
}: {
  memories: readonly MemoryEntry[];
  onSnapshot: (snapshot: LibrarySnapshot) => void;
}) {
  const { running, run } = useTidyRun(onSnapshot);
  if (!canTidy(memories)) return null;
  return (
    <Tooltip label={TIDY_TOOLTIP} placement="top">
      <Button variant="ghost" size="sm" loading={running} onClick={run}>
        Tidy
      </Button>
    </Tooltip>
  );
}

export function MemoryUpkeepSettings({
  tidy,
  learning,
  memories,
  onSnapshot,
}: {
  tidy: MemoryTidyState;
  learning: MemoryLearningState | undefined;
  memories: readonly MemoryEntry[];
  onSnapshot: (snapshot: LibrarySnapshot) => void;
}) {
  const { models, providerStatuses } = useStoreSelector(
    (state) => ({ models: state.models, providerStatuses: state.providerStatuses }),
    shallowEqual,
  );
  const { running, run } = useTidyRun(onSnapshot);

  const configure = (next: { enabled: boolean; provider?: ProviderKind; modelId?: string }) => {
    configureMemoryTidy(next)
      .then(onSnapshot)
      .catch((cause: unknown) => {
        toast.error(cause instanceof Error ? cause.message : 'Could not save the tidy-up setting.');
      });
  };

  const readyProviders = PROVIDERS.filter(
    (provider) =>
      provider === tidy.provider ||
      providerStatuses.find((status) => status.provider === provider)?.readiness === 'ready',
  );
  const catalog = tidy.provider
    ? providerModelCatalog(tidy.provider, models, providerStatuses)
    : [];
  const modelOptions: SelectOption<string>[] = [
    { value: '', label: 'Default model' },
    ...catalog.map((model) => ({
      value: model.id,
      label: model.displayName,
      disabledReason: model.unavailableReason,
    })),
  ];
  const tidyModel = catalogModel(catalog, tidy.modelId);
  if (tidy.modelId && !tidyModel) {
    modelOptions.push({ value: tidy.modelId, label: tidy.modelId });
  }

  return (
    <section>
      <SectionHeader
        title="Memory upkeep"
        description="One model you choose keeps memory current. It never changes what you wrote without asking, and every change can be undone."
      />
      <Card>
        {learning && <MemoryLearningRow learning={learning} onSnapshot={onSnapshot} />}
        <SettingRow
          label="Tidy automatically"
          description={`Merges duplicates and retires stale entries among the memories agents wrote, in a chat of its own. Starts once they have added ${String(tidy.threshold)} (${String(tidy.pendingCount)} so far).`}
        >
          <Switch
            label="Tidy memory automatically"
            checked={tidy.enabled}
            onChange={(enabled) => {
              configure({ enabled, provider: tidy.provider, modelId: tidy.modelId });
            }}
          />
        </SettingRow>
        <SettingRow label="Model" description="A small, inexpensive model is enough for this.">
          <div className="flex shrink-0 items-center gap-2">
            <Select
              label="Tidy-up harness"
              value={tidy.provider ?? ''}
              className="w-36"
              options={[
                { value: '', label: 'Default harness' },
                ...readyProviders.map((provider) => ({
                  value: provider,
                  label: PROVIDER_LABELS[provider],
                })),
              ]}
              onChange={(next) => {
                configure({ enabled: tidy.enabled, provider: next === '' ? undefined : next });
              }}
            />
            {tidy.provider && (
              <Select
                label="Tidy-up model"
                value={tidyModel?.id ?? tidy.modelId ?? ''}
                className="w-44"
                options={modelOptions}
                onChange={(next) => {
                  configure({
                    enabled: tidy.enabled,
                    provider: tidy.provider,
                    modelId: next || undefined,
                  });
                }}
              />
            )}
          </div>
        </SettingRow>
        <SettingRow
          label="Tidy now"
          description={
            tidy.lastRunAt
              ? `Last run ${formatRelativeTime(tidy.lastRunAt).toLowerCase()}`
              : 'Not run yet'
          }
        >
          <Tooltip label={TIDY_TOOLTIP} placement="top">
            <Button
              variant="secondary"
              size="sm"
              loading={running}
              disabled={!canTidy(memories)}
              onClick={run}
            >
              Tidy now
            </Button>
          </Tooltip>
        </SettingRow>
      </Card>
    </section>
  );
}

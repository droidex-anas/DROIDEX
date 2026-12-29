import { useState } from 'react';
import { ShieldCheck, Skill } from '@droidex/icons';
import {
  HARNESSES,
  harnessDefinition,
  LISTED_HARNESSES,
  LIBRARY_HARNESSES,
  type LibraryHarnessKey,
  type LibrarySnapshot,
  type LibraryUserProfile,
  type MemoryEntry,
  type MemoryHeaderPreview,
  type MemoryLearningState,
  type MemoryTidyState,
  type PersonalAccessEntry,
  type ProjectView,
  type ProviderKind,
} from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { EmptyState } from '../../components/ui/EmptyState';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { Select } from '../../components/ui/Select';
import { Tooltip } from '../../components/ui/Tooltip';
import { toast } from '../../lib/toast';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { fetchMemoryHeaderPreview, installDroidexMemorySkill } from './libraryClient';
import { formatRelativeTime } from './libraryFormat';
import { MemoryUpkeepSettings } from './MemoryTidy';

const NAMES = new Intl.ListFormat('en', { type: 'conjunction' });
const HEADERLESS = LISTED_HARNESSES.filter(
  (provider) => harnessDefinition(provider).library === null,
).map((provider) => PROVIDER_LABELS[provider]);

const LIBRARY_ONLY_SWITCHES = LIBRARY_HARNESSES.flatMap((harness) => {
  const { note } = HARNESSES[harness].library;
  return note ? [{ harness, note }] : [];
});

export function PersonalReadLog({ reads }: { reads: readonly PersonalAccessEntry[] }) {
  if (reads.length === 0) {
    return (
      <EmptyState
        icon={ShieldCheck}
        title="No personal reads logged"
        description="Personal facts stay out of automatic session headers. Whenever an agent explicitly reads one via memory_search, the reason and session appear here."
      />
    );
  }
  return (
    <Card>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-body">
          <thead className="bg-elevated/60">
            <tr>
              <th className="px-4 py-2.5 text-label text-muted">Personal fact</th>
              <th className="px-4 py-2.5 text-label text-muted">Reason</th>
              <th className="px-4 py-2.5 text-label text-muted">Session</th>
              <th className="px-4 py-2.5 text-right text-label text-muted">When</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-divider">
            {reads.map((item) => (
              <tr key={item.id}>
                <td className="max-w-72 truncate px-4 py-3 text-body text-primary">
                  {item.memoryText}
                </td>
                <td className="max-w-64 truncate px-4 py-3 text-body text-secondary">
                  {item.reason}
                </td>
                <td className="px-4 py-3 text-caption text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    {item.provider && (
                      <ModelIcon provider={PROVIDER_MARKS[item.provider]} size={13} />
                    )}
                    <span className="max-w-44 truncate">
                      {item.sessionTitle ?? item.appSessionId ?? 'Session'}
                    </span>
                  </span>
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-right text-caption tabular-nums text-muted">
                  {formatRelativeTime(item.accessedAt)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function HeaderAndHarnessesPanel({
  profile,
  initialPreview,
  projects,
  memories,
  memoryTidy,
  memoryLearning,
  onSnapshot,
  onToggleHarnessOnly,
  showHeaderPreview = true,
}: {
  profile: LibraryUserProfile;
  initialPreview: MemoryHeaderPreview;
  projects: readonly ProjectView[];
  memories: readonly MemoryEntry[];
  memoryTidy: MemoryTidyState;
  memoryLearning: MemoryLearningState | undefined;
  onSnapshot: (snapshot: LibrarySnapshot) => void;
  onToggleHarnessOnly: (harness: LibraryHarnessKey, enabled: boolean) => Promise<void>;
  showHeaderPreview?: boolean;
}) {
  const [preview, setPreview] = useState(initialPreview);
  const [previewProjectId, setPreviewProjectId] = useState('');
  const [previewProvider, setPreviewProvider] = useState<string>('claude');
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [installingSkill, setInstallingSkill] = useState(false);
  const [skillPath, setSkillPath] = useState<string | null>(null);

  const refreshPreview = async (nextProjectId: string, nextProvider: string) => {
    setLoadingPreview(true);
    try {
      const next = await fetchMemoryHeaderPreview({
        projectId: nextProjectId || undefined,
        provider: (nextProvider || undefined) as ProviderKind | undefined,
      });
      setPreview(next);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Could not update header preview.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const pct = Math.min(100, Math.round((preview.charCount / Math.max(1, preview.charLimit)) * 100));

  return (
    <div className="space-y-6">
      {showHeaderPreview && (
        <section>
          <SectionHeader
            title="Session header preview"
            description={`Shared through native instructions only, never in your messages. Excludes personal facts. ${NAMES.format(HEADERLESS)} ${HEADERLESS.length === 1 ? 'uses' : 'use'} memory tools without a header.`}
            action={
              <div className="flex items-center gap-2">
                {projects.length > 0 && (
                  <Select
                    label="Preview team scope"
                    value={previewProjectId}
                    className="w-40"
                    options={[
                      { value: '', label: 'Global only' },
                      ...projects.map((p) => ({ value: p.id, label: p.name })),
                    ]}
                    onChange={(next) => {
                      setPreviewProjectId(next);
                      void refreshPreview(next, previewProvider);
                    }}
                  />
                )}
                <Select
                  label="Preview harness"
                  value={previewProvider}
                  className="w-36"
                  options={(Object.keys(PROVIDER_LABELS) as ProviderKind[]).map((value) => ({
                    value,
                    label: PROVIDER_LABELS[value],
                  }))}
                  onChange={(next) => {
                    setPreviewProvider(next);
                    void refreshPreview(previewProjectId, next);
                  }}
                />
              </div>
            }
          />

          <Card padded className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-caption text-muted">
              <div className="flex items-center gap-2 tabular-nums">
                <span className="font-medium text-primary">
                  {preview.charCount.toLocaleString()} / {preview.charLimit.toLocaleString()} chars
                </span>
                <span aria-hidden="true">·</span>
                <span>~{preview.approxTokens} tokens</span>
                <span aria-hidden="true">·</span>
                <span>{preview.includedRuleCount} rules included</span>
                {preview.truncatedRuleCount > 0 && (
                  <Badge tone="warning">{preview.truncatedRuleCount} overflowed</Badge>
                )}
              </div>
              {loadingPreview && <span>Updating…</span>}
            </div>

            <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
              <div
                className={`h-full rounded-full transition-all duration-200 ${
                  pct > 90 ? 'bg-warning' : 'bg-accent'
                }`}
                style={{ width: `${String(pct)}%` }}
              />
            </div>

            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-bg p-4 font-mono text-caption text-secondary">
              {preview.text || 'No header content yet — add your profile or a preference rule.'}
            </pre>
          </Card>
        </section>
      )}

      <section>
        <SectionHeader
          title="Use DROIDEX Library only"
          description="Avoid split-brain memory by turning off built-in auto-memory inside harnesses started from DROIDEX."
        />
        <Card>
          {LIBRARY_ONLY_SWITCHES.map(({ harness, note }) => (
            <SettingRow
              key={harness}
              label={
                <span className="inline-flex items-center gap-2">
                  <ModelIcon provider={PROVIDER_MARKS[harness]} size={15} />
                  <span>{PROVIDER_LABELS[harness]}</span>
                </span>
              }
              description={note}
            >
              <Switch
                label={`Use Library only for ${PROVIDER_LABELS[harness]}`}
                checked={profile.libraryOnlyHarnesses[harness]}
                onChange={(checked) => {
                  void onToggleHarnessOnly(harness, checked);
                }}
              />
            </SettingRow>
          ))}
        </Card>
      </section>

      <MemoryUpkeepSettings
        tidy={memoryTidy}
        learning={memoryLearning}
        memories={memories}
        onSnapshot={onSnapshot}
      />

      <section>
        <SectionHeader
          title="External CLI skill"
          description="Install the shared droidex-memory skill so standalone terminal sessions know how to query and save memories."
        />
        <Card>
          <SettingRow
            label={
              <span className="inline-flex items-center gap-2">
                <Skill className="size-icon-md text-muted" aria-hidden="true" />
                <span>droidex-memory skill</span>
              </span>
            }
            description={skillPath ?? '~/.agents/skills/droidex-memory/SKILL.md'}
          >
            <Tooltip label="Write ~/.agents/skills/droidex-memory/SKILL.md" placement="top">
              <Button
                variant="secondary"
                size="sm"
                loading={installingSkill}
                onClick={() => {
                  setInstallingSkill(true);
                  void installDroidexMemorySkill()
                    .then((result) => {
                      setSkillPath(result.path);
                      toast.success(
                        result.created ? 'Installed droidex-memory skill' : 'Updated skill',
                      );
                    })
                    .catch((cause: unknown) => {
                      toast.error(
                        cause instanceof Error ? cause.message : 'Could not install skill.',
                      );
                    })
                    .finally(() => {
                      setInstallingSkill(false);
                    });
                }}
              >
                {skillPath ? 'Reinstall' : 'Install skill'}
              </Button>
            </Tooltip>
          </SettingRow>
        </Card>
      </section>
    </div>
  );
}

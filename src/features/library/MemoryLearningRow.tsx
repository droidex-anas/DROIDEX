import type { LibrarySnapshot, MemoryLearningRun, MemoryLearningState } from '@droidex/protocol';
import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { toast } from '../../lib/toast';
import { configureMemoryLearning } from './libraryClient';
import { formatRelativeTime } from './libraryFormat';

const WHAT_IT_DOES =
  'Once your agents are quiet, the model below reads what you typed by hand and keeps the lasting rules and repository facts you stated. You can undo every change, and it asks before touching anything you wrote.';

const NEEDS: Record<NonNullable<MemoryLearningState['needs']>, string> = {
  model: 'Pick a Claude Code or Codex model below to turn this on.',
  harness: 'Only Claude Code and Codex can do this without leaving a chat behind. Pick one below.',
};

function whatChanged(run: MemoryLearningRun): string {
  if (run.error) return `could not learn: ${run.error}`;
  const changes = [
    [run.added, 'added'],
    [run.corrected, 'corrected'],
    [run.retired, 'retired'],
    [run.suggested, 'waiting for your yes'],
  ] as const;
  const made = changes.filter(([count]) => count > 0);
  return made.map(([count, what]) => `${String(count)} ${what}`).join(', ') || 'nothing to learn';
}

function progress({ lastRun, today, runsPerDay }: MemoryLearningState): string {
  const used = `Today: ${String(today.runs)} of ${String(runsPerDay)} runs, ${today.tokens.toLocaleString()} tokens.`;
  if (!lastRun) return `Not run yet. ${used}`;
  const last = `Last run ${formatRelativeTime(lastRun.at).toLowerCase()}, ${lastRun.tokens.toLocaleString()} tokens`;
  return `${last}: ${whatChanged(lastRun)}. ${used}`;
}

/** Memory upkeep's switch for learning from finished chats, and what the last pass did. */
export function MemoryLearningRow({
  learning,
  onSnapshot,
}: {
  learning: MemoryLearningState;
  onSnapshot: (snapshot: LibrarySnapshot) => void;
}) {
  const { enabled, needs } = learning;
  return (
    <SettingRow
      label="Learn from finished chats"
      description={
        <>
          <p>{WHAT_IT_DOES}</p>
          {(needs !== undefined || enabled) && (
            <p className="mt-1 tabular-nums">{needs ? NEEDS[needs] : progress(learning)}</p>
          )}
        </>
      }
    >
      <Switch
        label="Learn from finished chats"
        checked={enabled}
        disabled={needs !== undefined && !enabled}
        onChange={(next) => {
          configureMemoryLearning(next)
            .then(onSnapshot)
            .catch((cause: unknown) => {
              toast.error(cause instanceof Error ? cause.message : 'Could not save the setting.');
            });
        }}
      />
    </SettingRow>
  );
}

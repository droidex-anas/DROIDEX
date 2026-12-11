import { type ProviderKind, type ProviderStatus } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { harnessChoice, PROVIDER_MARKS, runnableProviders } from './providerIdentity';

// The harness column of the classic model popover: one mark per CLI a new chat
// can run on.
export default function HarnessRail({
  current,
  statuses,
  onSelect,
}: {
  current: ProviderKind;
  statuses: ProviderStatus[];
  onSelect: (provider: ProviderKind) => void;
}) {
  const readyProviders = runnableProviders(statuses);
  if (readyProviders.length === 0) return null;
  return (
    <div
      role="radiogroup"
      aria-label="Harness"
      className="flex w-11 shrink-0 flex-col items-center gap-1 py-1.5"
    >
      {readyProviders.map((provider) => {
        const { selected, title } = harnessChoice(provider, current);
        const tone = selected
          ? 'bg-active text-primary dark:bg-surface'
          : 'text-muted hover:bg-elevated dark:hover:bg-surface/60 hover:text-primary';
        return (
          <button
            key={provider}
            type="button"
            role="radio"
            aria-checked={selected}
            title={title}
            onClick={() => {
              if (!selected) onSelect(provider);
            }}
            className={`grid size-control-md place-items-center rounded-md transition-colors ${tone}`}
          >
            <ModelIcon provider={PROVIDER_MARKS[provider]} size={16} />
          </button>
        );
      })}
    </div>
  );
}

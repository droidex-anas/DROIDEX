import { PROVIDER_LABELS, PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { BrandMark } from '../BrandMark';
import { ModelIcon } from '../ModelIcon';
import { Button } from '../ui/Button';
import { SetupTitle } from './SetupTitle';
import { AGENTS } from './agents';

export function Welcome({
  finishing,
  onStart,
  onSkip,
}: {
  finishing: boolean;
  onStart: () => void;
  onSkip: () => void;
}) {
  return (
    <div className="flex h-full flex-col justify-center pb-20">
      <SetupTitle className="droid-rise">
        Welcome to
        <BrandMark size={52} className="ob-hero-mark" />
      </SetupTitle>
      <p
        className="droid-rise mt-5 max-w-sm text-body-lg text-secondary"
        style={{ animationDelay: '80ms' }}
      >
        One desktop for your coding agents. Run them side by side, each in its own chats.
      </p>
      <div className="droid-rise mt-9 flex w-80 flex-col gap-2" style={{ animationDelay: '160ms' }}>
        <Button variant="primary" data-primary className="w-full" onClick={onStart}>
          Get started
        </Button>
        <Button
          variant="secondary"
          className="w-full"
          loading={finishing}
          disabled={finishing}
          onClick={onSkip}
        >
          Skip setup
        </Button>
      </div>
      <div
        className="droid-rise mt-12 flex flex-col gap-2 text-caption"
        style={{ animationDelay: '240ms' }}
      >
        <span className="whitespace-nowrap text-quiet">Works with</span>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-muted">
          {AGENTS.map((agent) => (
            <span
              key={agent}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap"
            >
              <ModelIcon provider={PROVIDER_MARKS[agent]} size={14} />
              {PROVIDER_LABELS[agent]}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

import { PROVIDER_LABELS, PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { BrandMark } from '../BrandMark';
import { ModelIcon } from '../ModelIcon';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { AGENTS } from './agents';
import { SetupTitle } from './SetupTitle';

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
        Every coding agent you use, side by side on one desktop.
      </p>
      <div
        className="droid-rise mt-9 flex w-80 phone:w-full flex-col gap-2"
        style={{ animationDelay: '160ms' }}
      >
        <Button variant="primary" data-primary className="w-full" onClick={onStart}>
          Get started
        </Button>
        <Button
          variant="ghost"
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
        <div className="flex items-center gap-4 text-muted">
          {AGENTS.map((agent) => (
            <Tooltip key={agent} label={PROVIDER_LABELS[agent]}>
              <span role="img" aria-label={PROVIDER_LABELS[agent]} className="flex shrink-0">
                <ModelIcon provider={PROVIDER_MARKS[agent]} size={20} />
              </span>
            </Tooltip>
          ))}
        </div>
      </div>
    </div>
  );
}

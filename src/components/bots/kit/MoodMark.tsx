import type { BotMood } from '@droidex/protocol';
import { Check } from '@droidex/icons';
import { cn } from '../../ui/cn';
import { Hourglass } from '../Hourglass';
import { MOOD_LABEL } from '../moodLabels';

/**
 * What the bot is up to, as one small moving mark beside its name: dots while
 * it thinks, bars while it works, an hourglass while it waits for its agents, a
 * tapping ring when it is stuck, a pulse when it needs you, a check when it is done. Nothing when there is nothing to say.
 */
export function MoodMark({ mood, className }: { mood: BotMood; className?: string }) {
  if (mood === 'idle' || mood === 'asleep') return null;
  return (
    <span
      role="img"
      aria-label={MOOD_LABEL[mood]}
      title={MOOD_LABEL[mood]}
      data-mark={mood}
      className={cn(
        'bot-mark flex size-icon-sm shrink-0 items-center justify-center text-secondary',
        className,
      )}
    >
      <Mark mood={mood} />
    </span>
  );
}

function Mark({ mood }: { mood: Exclude<BotMood, 'idle' | 'asleep'> }) {
  switch (mood) {
    case 'thinking':
      return (
        <>
          <i className="bg-secondary" />
          <i className="bg-secondary" />
          <i className="bg-secondary" />
        </>
      );
    case 'working':
      return (
        <>
          <i className="bg-text" />
          <i className="bg-text" />
          <i className="bg-text" />
        </>
      );
    case 'done':
      return <Check className="size-icon-sm text-success" aria-hidden="true" />;
    case 'needs_you':
      return <i className="bg-warning" />;
    case 'stuck':
      return <i className="text-warning" />;
    case 'waiting':
      return <Hourglass size={14} strokeWidth={2.6} />;
    case 'scouting':
      return <i className="text-secondary" />;
  }
}

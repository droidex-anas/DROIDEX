import type { BotMood, Teammate } from '@droidex/protocol';
import { MoodMark } from '../../components/bots/kit/MoodMark';
import { OpensMark } from '../../components/bots/kit/BotCard';
import { TeammateFace } from './TeammateFace';

/** A teammate over the top of its chat, as Bot stands over its own. Opens its settings. */
export function NamedFace({
  teammate,
  mood,
  onClick,
}: {
  teammate: Teammate;
  mood: BotMood;
  onClick: () => void;
}) {
  return (
    // Over the window's drag strip, which would take its clicks.
    <div className="pointer-events-none absolute inset-x-0 top-7 z-30 flex justify-center">
      <button
        type="button"
        aria-label={`${teammate.name}’s settings`}
        onClick={onClick}
        className="no-drag group pointer-events-auto flex flex-col items-center rounded-lg"
      >
        <TeammateFace look={teammate.look} size={44} mood={mood} />
        <span className="-mt-1 flex h-control-sm max-w-72 items-center gap-2 rounded-full bg-raised pl-3 pr-2 text-label text-primary shadow-sm transition-colors duration-quick ease-out group-hover:bg-raised-hover">
          <span className="truncate">{teammate.name}</span>
          <MoodMark mood={mood} />
          <span className="-ml-1 flex">
            <OpensMark />
          </span>
        </span>
      </button>
    </div>
  );
}

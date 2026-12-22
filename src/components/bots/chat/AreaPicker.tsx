import { cn } from '../../ui/cn';
import { BOT_AREAS, type BotArea } from './botAreas';

/** What the bot looks after: press as many as you like. */
export function AreaPicker({
  value,
  onToggle,
}: {
  value: readonly BotArea[];
  onToggle: (area: BotArea) => void;
}) {
  return (
    <div role="group" aria-label="Looks after" className="flex flex-wrap gap-2">
      {BOT_AREAS.map(({ id, label, icon: Icon }) => {
        const on = value.includes(id);
        return (
          <button
            key={id}
            type="button"
            aria-pressed={on}
            onClick={() => {
              onToggle(id);
            }}
            className={cn(
              'flex h-control-md items-center gap-2 rounded-full px-3.5 text-body-strong transition duration-quick ease-out active:scale-97',
              on
                ? 'bg-text text-bg'
                : 'bg-elevated text-secondary hover:bg-active hover:text-primary',
            )}
          >
            <Icon className="size-icon-sm shrink-0" aria-hidden="true" />
            {label}
          </button>
        );
      })}
    </div>
  );
}

export function toggled(areas: readonly BotArea[], area: BotArea): BotArea[] {
  return areas.includes(area) ? areas.filter((other) => other !== area) : [...areas, area];
}

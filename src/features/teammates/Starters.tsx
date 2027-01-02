import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';

/** What to ask a teammate first, each sent with a press. */
export function Starters({
  starters,
  onPick,
  className,
}: {
  starters: readonly string[];
  onPick: (text: string) => void;
  className: string;
}) {
  if (starters.length === 0) return null;
  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      {starters.map((text) => (
        <Button
          key={text}
          size="sm"
          shape="round"
          shrinkable
          title={text}
          onClick={({ detail }) => {
            if (detail < 2) onPick(text);
          }}
        >
          {text}
        </Button>
      ))}
    </div>
  );
}

import type { ReactNode } from 'react';
import { Collapse, FoldChevron } from '../../ui/Collapse';
import { setBotUi, useBotUi } from './botUi';

/** One part of the bot's activity, which folds. It stays folded until the window closes. */
export function ActivityGroup({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  const { folded } = useBotUi();
  const open = !folded.includes(title);
  return (
    <section aria-label={title} className="pt-3">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            setBotUi({
              folded: open ? [...folded, title] : folded.filter((other) => other !== title),
            });
          }}
          className="group flex min-h-control-sm items-center gap-1 rounded-md px-3 text-label text-muted transition-colors duration-quick ease-out hover:text-secondary"
        >
          {title}
          {count !== undefined && <span className="tabular-nums">· {count}</span>}
          <FoldChevron open={open} />
        </button>
      </h3>
      <Collapse open={open}>{children}</Collapse>
    </section>
  );
}

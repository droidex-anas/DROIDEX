import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Collapse, FoldChevron } from '../../ui/Collapse';
import { Row } from '../../ui/Row';

/** Rows that belong together in the bot's Customize tab. */
export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col empty:hidden">
      {title && <h3 className="px-3 pb-1 text-label text-muted">{title}</h3>}
      {children}
    </section>
  );
}

/** A list that stays folded behind its row until you want it. */
export function FoldedList({
  icon,
  label,
  meta,
  note,
  children,
}: {
  icon: ReactNode;
  label: string;
  /** What is in it, in a word: how many, say. */
  meta: ReactNode;
  /** What the list is, once it is open. */
  note?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const fold = useRef<HTMLDivElement>(null);
  // One near the end of the tab comes up from below the edge as it opens.
  useEffect(() => {
    const list = fold.current;
    if (!open || !list) return;
    const follow = new ResizeObserver(() => {
      list.scrollIntoView({ block: 'nearest' });
    });
    follow.observe(list);
    // Once it is open, a later resize leaves you where you scrolled to.
    const opened = setTimeout(() => {
      follow.disconnect();
    }, 300);
    return () => {
      clearTimeout(opened);
      follow.disconnect();
    };
  }, [open]);
  return (
    <div ref={fold}>
      <Row
        icon={icon}
        label={label}
        meta={meta}
        trailing={<FoldChevron open={open} />}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      />
      <Collapse open={open}>
        {note && <p className="pb-1 pl-9 pr-3 text-caption text-muted">{note}</p>}
        <ul className="flex flex-col pb-1 pt-1">{children}</ul>
      </Collapse>
    </div>
  );
}

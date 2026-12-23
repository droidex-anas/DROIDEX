import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Reorder, useDragControls, useReducedMotion } from 'framer-motion';
import { Check, GripVertical, type IconComponent } from '@droidex/icons';
import type { NavItem, NavLayout } from '../lib/sidebarNavLayout';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { cn } from './ui/cn';
import { pushEscapeLayer } from './ui/escapeStack';

interface Props {
  layout: NavLayout;
  items: Record<NavItem, { label: string; icon: IconComponent }>;
  onChange: (layout: NavLayout) => void;
  onDone: () => void;
}

// The navigation rows in place, as a list to edit: a check keeps a row in the
// sidebar (unchecked rows wait under More), and the grip reorders by drag or
// Alt with Up or Down. Every change saves at once; Done or Escape returns.
export function SidebarNavEditor({ layout, items, onChange, onDone }: Props) {
  const titleId = useId();
  const helpId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  // A drag previews the order and saves it once, on drop.
  const [dragOrder, setDragOrder] = useState<NavItem[] | null>(null);
  const dragOrderRef = useRef<NavItem[] | null>(null);
  const order = dragOrder ?? layout.order;

  useEffect(() => pushEscapeLayer(onDone), [onDone]);
  // The menu item that opened the editor is gone, so focus starts in the list.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[role="checkbox"]')?.focus();
  }, []);

  const previewOrder = (next: NavItem[]) => {
    dragOrderRef.current = next;
    setDragOrder(next);
  };
  // A cancelled gesture (pointercancel) drops the preview instead of saving it.
  const endDrag = (dropped: boolean) => {
    const next = dragOrderRef.current;
    dragOrderRef.current = null;
    setDragOrder(null);
    if (next && dropped) onChange({ ...layout, order: next });
  };
  const move = (item: NavItem, step: -1 | 1) => {
    const from = layout.order.indexOf(item);
    const to = from + step;
    if (to < 0 || to >= layout.order.length) return;
    const next = [...layout.order];
    next.splice(from, 1);
    next.splice(to, 0, item);
    onChange({ ...layout, order: next });
  };
  const toggle = (item: NavItem) => {
    const hidden = layout.hidden.includes(item)
      ? layout.hidden.filter((each) => each !== item)
      : [...layout.hidden, item];
    onChange({ ...layout, hidden });
  };

  return (
    <Card role="group" aria-labelledby={titleId} className="p-1">
      <div className="flex items-center gap-2 py-0.5 pl-2 pr-0.5">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-body-strong text-primary">
          Customize sidebar
        </h2>
        <Button variant="primary" size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
      <span id={helpId} className="sr-only">
        Drag the grip to reorder. Alt with Up or Down moves the row.
      </span>
      <Reorder.Group
        ref={listRef}
        as="div"
        axis="y"
        values={order}
        onReorder={previewOrder}
        className="mt-1"
      >
        {order.map((item) => {
          const Icon = items[item].icon;
          return (
            <EditorRow
              key={item}
              item={item}
              label={items[item].label}
              icon={<Icon className="size-icon-md shrink-0 text-muted" aria-hidden="true" />}
              shown={!layout.hidden.includes(item)}
              helpId={helpId}
              onToggle={() => {
                toggle(item);
              }}
              onMove={(step) => {
                move(item, step);
              }}
              onDragEnd={endDrag}
            />
          );
        })}
      </Reorder.Group>
    </Card>
  );
}

function EditorRow({
  item,
  label,
  icon,
  shown,
  helpId,
  onToggle,
  onMove,
  onDragEnd,
}: {
  item: NavItem;
  label: string;
  icon: ReactNode;
  shown: boolean;
  helpId: string;
  onToggle: () => void;
  onMove: (step: -1 | 1) => void;
  onDragEnd: (dropped: boolean) => void;
}) {
  const dragControls = useDragControls();
  const reduceMotion = useReducedMotion();
  return (
    <Reorder.Item
      as="div"
      value={item}
      dragListener={false}
      dragControls={dragControls}
      transition={reduceMotion ? { duration: 0 } : undefined}
      onDragEnd={(event) => {
        onDragEnd(event.type !== 'pointercancel');
      }}
      className="relative flex items-center rounded-md bg-surface"
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={shown}
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-1.5 text-left transition-colors duration-150 hover:bg-elevated focus-visible:bg-elevated"
      >
        <span
          className={cn(
            'flex size-4 shrink-0 items-center justify-center rounded-full transition-colors duration-150',
            shown
              ? 'bg-accent text-bg'
              : // eslint-disable-next-line design-policy/design-tokens -- an empty checkbox's outline, not a surface edge: a fill alone reads at 1.4:1
                'border border-muted',
          )}
        >
          {shown && <Check className="size-icon-sm" aria-hidden="true" />}
        </span>
        {icon}
        <span className="min-w-0 flex-1 truncate text-body text-primary">{label}</span>
      </button>
      <button
        type="button"
        aria-label={`Move ${label}`}
        aria-describedby={helpId}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onPointerDown={(event) => {
          if (event.button === 0) dragControls.start(event);
        }}
        onKeyDown={(event) => {
          if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
          event.preventDefault();
          onMove(event.key === 'ArrowUp' ? -1 : 1);
        }}
        className="flex size-control-sm shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted transition-colors hover:text-primary focus-visible:text-primary active:cursor-grabbing"
      >
        <GripVertical className="size-icon-md" />
      </button>
    </Reorder.Item>
  );
}

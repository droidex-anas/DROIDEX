import { useId, useRef, useState } from 'react';
import { Reorder, useDragControls, useReducedMotion } from 'framer-motion';
import { GripVertical, type IconComponent } from '@droidex/icons';
import type { NavItem, NavLayout } from '../lib/sidebarNavLayout';
import { Switch } from './Switch';
import { cn } from './ui/cn';
import { ITEM_ROW, Menu } from './ui/Menu';
import { Popover, type PopoverProps } from './ui/Popover';

interface Props extends Pick<PopoverProps, 'open' | 'onClose' | 'anchorRef' | 'alignRef'> {
  layout: NavLayout;
  items: Record<NavItem, { label: string; icon: IconComponent }>;
  onChange: (layout: NavLayout) => void;
}

// The navigation rows as a list to edit, beside the sidebar it changes: a
// switch keeps a row there (the others wait under More), and the grip reorders
// by drag or Alt with Up or Down. Every change saves at once.
export function SidebarNavEditor({ layout, items, onChange, ...popover }: Props) {
  const helpId = useId();
  // A drag previews the order and saves it once, on drop.
  const [dragOrder, setDragOrder] = useState<NavItem[] | null>(null);
  const dragOrderRef = useRef<NavItem[] | null>(null);
  const order = dragOrder ?? layout.order;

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
    <Popover
      {...popover}
      label="Customize sidebar"
      placement="right-start"
      width={260}
      className="p-1.5"
    >
      <Menu.Label>Customize sidebar</Menu.Label>
      <span id={helpId} className="sr-only">
        Drag the grip to reorder. Alt with Up or Down moves the row.
      </span>
      <Reorder.Group as="div" axis="y" values={order} onReorder={previewOrder}>
        {order.map((item) => (
          <EditorRow
            key={item}
            item={item}
            {...items[item]}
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
        ))}
      </Reorder.Group>
    </Popover>
  );
}

function EditorRow({
  item,
  label,
  icon: Icon,
  shown,
  helpId,
  onToggle,
  onMove,
  onDragEnd,
}: {
  item: NavItem;
  label: string;
  icon: IconComponent;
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
      className={cn(ITEM_ROW, 'relative bg-raised')}
    >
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
        className="-m-1 flex shrink-0 cursor-grab touch-none rounded-md p-1 text-muted transition-colors hover:text-primary focus-visible:text-primary active:cursor-grabbing"
      >
        <GripVertical className="size-icon-md" />
      </button>
      <Icon className="size-icon-md shrink-0 text-muted" aria-hidden="true" />
      <span
        className={cn(
          'min-w-0 flex-1 truncate transition-colors duration-150',
          shown ? 'text-primary' : 'text-muted',
        )}
      >
        {label}
      </span>
      <Switch label={`Show ${label}`} checked={shown} onChange={onToggle} />
    </Reorder.Item>
  );
}

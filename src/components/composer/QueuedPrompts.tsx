import { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Component,
  Ellipsis,
  GripVertical,
  ListPlus,
  MousePointerSquareDashed,
  Pencil,
  X,
  Frame,
} from '@droidex/icons';
import type { QueuedPrompt } from '../../lib/promptQueue';
import { resetsWhen } from '../../lib/usageLimit';
import type { UsageLimit } from '@droidex/protocol';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';
import { Tooltip } from '../ui/Tooltip';
import { PendingPromptPreview } from './PendingPromptPreview';
import { RowChip } from './RowChip';

function deliveryHint(usageLimit: UsageLimit | undefined): string {
  if (!usageLimit) return 'sends after the current turn';
  if (usageLimit.resetsAt === undefined) return 'held while the usage limit is reached';
  return `sends when the limit resets ${resetsWhen(usageLimit.resetsAt, Date.now())}`;
}

// Prompts staged while the model is busy; they send one at a time after the
// current turn, or once the usage limit the chat is held on lifts. Rows are
// HTML5-draggable to reorder; the drag state lives here because nothing
// outside the list cares about an in-flight reorder. Touch has no HTML5 drag,
// so there each row's ⋯ menu moves, edits and deletes it; a phone also folds
// the list into its count until tapped open.
export function QueuedPrompts({
  queue,
  usageLimit,
  workspaceRoot,
  onReorder,
  onEdit,
  onRemove,
}: {
  queue: QueuedPrompt[];
  usageLimit: UsageLimit | undefined;
  workspaceRoot?: string | null;
  onReorder: (from: number, to: number) => void;
  onEdit: (prompt: QueuedPrompt) => void;
  onRemove: (id: string) => void;
}) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const { phone, touch } = useViewportLayout();
  const [expanded, setExpanded] = useState(false);

  if (queue.length === 0) {
    // The next queue starts folded.
    if (expanded) setExpanded(false);
    return null;
  }

  const handleDrop = (to: number) => {
    if (dragIndex !== null && dragIndex !== to) onReorder(dragIndex, to);
    setDragIndex(null);
    setDragOverIndex(null);
  };

  return (
    <div className="mb-2 flex flex-col gap-2">
      {phone ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded);
          }}
          className="touch-target flex min-w-0 items-center gap-2 self-start px-1 text-label tabular-nums text-muted"
        >
          <ListPlus className="size-icon-sm shrink-0" />
          <span className="truncate">
            {queue.length} queued · {deliveryHint(usageLimit)}
          </span>
          <ChevronDown
            className={`size-icon-sm shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`}
          />
        </button>
      ) : (
        <div className="flex items-center gap-2 px-1 text-label tabular-nums text-muted">
          <ListPlus className="size-icon-sm" />
          Queued · {deliveryHint(usageLimit)}
        </div>
      )}
      {(!phone || expanded) &&
        queue.map((p, i) => {
          return (
            <div
              key={p.id}
              draggable={!touch}
              onDragStart={() => {
                setDragIndex(i);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverIndex(i);
              }}
              onDrop={() => {
                handleDrop(i);
              }}
              onDragEnd={() => {
                setDragIndex(null);
                setDragOverIndex(null);
              }}
              className={`group flex items-start gap-2 rounded-lg bg-elevated px-2 py-1.5 transition-colors ${
                dragOverIndex === i && dragIndex !== null && dragIndex !== i
                  ? // eslint-disable-next-line design-policy/design-tokens -- dashed drop target: drag cue
                    'outline-dashed outline-1 outline-divider-strong'
                  : ''
              }`}
            >
              {!touch && (
                <Tooltip label="Drag to reorder">
                  <span className="flex h-control-sm cursor-grab items-center text-muted active:cursor-grabbing">
                    <GripVertical className="size-icon-sm" />
                  </span>
                </Tooltip>
              )}
              <PendingPromptPreview
                text={p.text}
                files={p.files}
                skills={p.skills}
                workspaceRoot={workspaceRoot}
              >
                {p.design && p.design.references.length > 0 && (
                  <RowChip icon={MousePointerSquareDashed}>
                    {p.design.references.length} reference
                    {p.design.references.length === 1 ? '' : 's'}
                  </RowChip>
                )}
                {p.framePins && p.framePins.length > 0 && (
                  <RowChip icon={Frame}>
                    {p.framePins.length === 1
                      ? p.framePins[0].name
                      : `${String(p.framePins.length)} frames`}
                  </RowChip>
                )}
                {p.componentPins && p.componentPins.length > 0 && (
                  <RowChip icon={Component}>
                    {p.componentPins.length === 1
                      ? p.componentPins[0].name
                      : `${String(p.componentPins.length)} components`}
                  </RowChip>
                )}
              </PendingPromptPreview>
              {touch ? (
                <QueuedRowMenu
                  first={i === 0}
                  last={i === queue.length - 1}
                  onMove={(by) => {
                    onReorder(i, i + by);
                  }}
                  onEdit={() => {
                    onEdit(p);
                  }}
                  onRemove={() => {
                    onRemove(p.id);
                  }}
                />
              ) : (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={Pencil}
                    aria-label="Edit in composer"
                    title="Edit in composer"
                    onClick={() => {
                      onEdit(p);
                    }}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={X}
                    aria-label="Delete"
                    title="Delete"
                    onClick={() => {
                      onRemove(p.id);
                    }}
                  />
                </div>
              )}
            </div>
          );
        })}
    </div>
  );
}

// A queued row's actions on touch, behind one ⋯ button: a finger has no drag
// to reorder with, and four small buttons would crowd out the prompt.
function QueuedRowMenu({
  first,
  last,
  onMove,
  onEdit,
  onRemove,
}: {
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1) => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={buttonRef}
        variant="ghost"
        size="sm"
        icon={Ellipsis}
        aria-label="Queued prompt actions"
        aria-haspopup="menu"
        aria-expanded={open}
        className="touch-target"
        onClick={() => {
          setOpen(!open);
        }}
      />
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={buttonRef}
        label="Queued prompt"
        placement="top-end"
      >
        {!first && (
          <Menu.Item
            icon={ArrowUp}
            onSelect={() => {
              onMove(-1);
            }}
          >
            Move up
          </Menu.Item>
        )}
        {!last && (
          <Menu.Item
            icon={ArrowDown}
            onSelect={() => {
              onMove(1);
            }}
          >
            Move down
          </Menu.Item>
        )}
        <Menu.Item icon={Pencil} onSelect={onEdit}>
          Edit in composer
        </Menu.Item>
        <Menu.Item icon={X} danger onSelect={onRemove}>
          Delete
        </Menu.Item>
      </Menu>
    </>
  );
}

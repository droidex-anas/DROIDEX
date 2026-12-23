import { lazy, type RefObject, useRef, useState } from 'react';
import type { Placement } from '@floating-ui/react';
import type { SkillInfo } from '@droidex/protocol';
import { Plus } from '@droidex/icons';
import { LazyBoundary } from '../ui/LazyBoundary';
import { Menu } from '../ui/Menu';
import { Popover } from '../ui/Popover';
import { Tooltip } from '../ui/Tooltip';
import type { ProviderAppCommands } from './menuItems';

const loadAddPicker = () => import('./AddPicker');
const AddPicker = lazy(loadAddPicker);
// Reaching for the button fetches the list, so the menu opens already filled.
const preloadAddPicker = () => {
  void loadAddPicker().catch(() => undefined);
};

// The plus button and what it opens: everything the next prompt can carry
// beyond words, in one searchable list. The composer's own actions lead, then
// the harness's commands, skills and plugins, the same ones `/` and `@` offer.
export default function AddMenu({
  open,
  onOpenChange,
  onReturnFocus,
  composerRef,
  placement,
  ...pickerProps
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  visualizeSelected: boolean;
  specMode: boolean;
  onAttachFiles: () => void;
  onToggleVisualize: () => void;
  /** DROIDEX's own commands for this harness; `/spec` among them offers spec mode. */
  commands: ProviderAppCommands;
  catalog: SkillInfo[];
  appTools: SkillInfo[];
  onPickRow: (row: SkillInfo) => void;
  /** Hands focus back to the draft, where the prompt continues. */
  onReturnFocus: () => void;
  /** The composer's card: the menu opens against it, as wide as it is. */
  composerRef: RefObject<HTMLElement | null>;
  placement: Placement;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Each opening starts with an empty search, even one that catches the last
  // opening still fading out.
  const [opening, setOpening] = useState(0);
  const [width, setWidth] = useState<number>();
  // Closing while focus is in the panel (Escape, a chosen row, a press that
  // has not moved it yet) hands it to the draft rather than the button.
  const close = () => {
    if (panelRef.current?.contains(document.activeElement)) onReturnFocus();
    onOpenChange(false);
  };

  return (
    <>
      <Tooltip label="Add files or a plugin" disabled={open}>
        <button
          ref={triggerRef}
          type="button"
          onPointerEnter={preloadAddPicker}
          onFocus={preloadAddPicker}
          onClick={() => {
            if (!open) {
              setOpening(opening + 1);
              setWidth(composerRef.current?.offsetWidth);
            }
            onOpenChange(!open);
          }}
          className={`flex size-control-sm shrink-0 items-center justify-center rounded-md transition-colors ${
            open ? 'bg-active text-primary' : 'text-muted hover:bg-active/60 hover:text-primary'
          }`}
          aria-label="Add files or a plugin"
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <Plus className="size-icon-md" aria-hidden="true" />
        </button>
      </Tooltip>
      <Popover
        ref={panelRef}
        open={open}
        onClose={close}
        anchorRef={triggerRef}
        alignRef={composerRef}
        label="Add to this prompt"
        placement={placement}
        width={width}
      >
        <LazyBoundary
          loading={<Menu.Note>Loading prompt options…</Menu.Note>}
          error={<Menu.Note>Prompt options unavailable. Reload the window to try again.</Menu.Note>}
        >
          <AddPicker key={opening} {...pickerProps} close={close} />
        </LazyBoundary>
      </Popover>
    </>
  );
}

import {
  lazy,
  startTransition,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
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
const loadLibraryAttachPicker = () => import('./LibraryAttachPicker');
const LibraryAttachPicker = lazy(loadLibraryAttachPicker);
const preloadPickers = () => {
  void loadAddPicker().catch(() => undefined);
  void loadLibraryAttachPicker().catch(() => undefined);
};

// The plus button and what it opens: everything the next prompt can carry
// beyond words, in one searchable list. The composer's own actions lead, then
// the harness's commands, skills and plugins, the same ones `/` and `@` offer.
export default function AddMenu({
  open,
  onOpenChange,
  draftKey,
  appSessionId,
  workspaceCwd,
  onReturnFocus,
  composerRef,
  placement,
  ...pickerProps
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draftKey: string;
  appSessionId: string | null;
  workspaceCwd?: string | null;
  visualizeSelected: boolean;
  specMode: boolean;
  onAttachFiles: () => void;
  onToggleVisualize: () => void;
  /** DROIDEX's own commands for this harness; `/spec` among them offers spec mode. */
  commands: ProviderAppCommands;
  catalog: SkillInfo[];
  appTools: SkillInfo[];
  teammates: SkillInfo[];
  connectors: SkillInfo[];
  onPickRow: (row: SkillInfo) => void;
  /** Hands focus back to the draft, where the prompt continues. */
  onReturnFocus: () => void;
  /** The composer's card: the menu opens against it, as wide as it is. */
  composerRef: RefObject<HTMLElement | null>;
  placement: Placement;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(open);
  useLayoutEffect(() => {
    openRef.current = open;
  }, [open]);
  // Each opening starts with an empty search, even one that catches the last
  // opening still fading out.
  const [opening, setOpening] = useState(0);
  const [view, setView] = useState<'add' | 'library'>('add');
  const [width, setWidth] = useState<number>();

  // Another chat taking the composer closes the menu, so what is picked never
  // lands in a draft the user has left.
  useEffect(() => {
    onOpenChange(false);
  }, [draftKey, onOpenChange]);

  // Both lists are code-split, so each shows in a transition: React has it ready
  // first, instead of Suspense holding its content back for 300ms.
  const show = (next: 'add' | 'library') => {
    startTransition(() => {
      setView(next);
    });
  };

  // Closing while focus is in the panel (Escape, a chosen row, a press that
  // has not moved it yet) hands it to the draft rather than the button.
  const close = () => {
    if (panelRef.current?.contains(document.activeElement)) onReturnFocus();
    onOpenChange(false);
  };

  const inPopover = (content: ReactNode) => (
    <Popover
      ref={panelRef}
      open={open}
      onClose={close}
      anchorRef={triggerRef}
      alignRef={composerRef}
      label={view === 'library' ? 'Attach from Library' : 'Add to this prompt'}
      placement={placement}
      width={width}
    >
      {content}
    </Popover>
  );

  return (
    <>
      <Tooltip label="Add files or a plugin" disabled={open}>
        <button
          ref={triggerRef}
          type="button"
          onPointerEnter={preloadPickers}
          onFocus={preloadPickers}
          onClick={() => {
            if (open) {
              onOpenChange(false);
              return;
            }
            const composerWidth = composerRef.current?.offsetWidth;
            startTransition(() => {
              setOpening(opening + 1);
              setView('add');
              setWidth(composerWidth);
              onOpenChange(true);
            });
          }}
          className={`touch-target flex size-control-sm shrink-0 items-center justify-center rounded-md transition-colors ${
            open ? 'bg-active text-primary' : 'text-muted hover:bg-active/60 hover:text-primary'
          }`}
          aria-label="Add files or a plugin"
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <Plus className="size-icon-md" aria-hidden="true" />
        </button>
      </Tooltip>
      <LazyBoundary
        error={inPopover(
          <Menu.Note>Prompt options unavailable. Reload the window to try again.</Menu.Note>,
        )}
      >
        {inPopover(
          view === 'library' ? (
            <LibraryAttachPicker
              key={`${String(opening)}:${draftKey}`}
              draftKey={draftKey}
              appSessionId={appSessionId}
              workspaceCwd={workspaceCwd}
              onBack={() => {
                show('add');
              }}
              close={close}
              isOpen={() => openRef.current}
            />
          ) : (
            <AddPicker
              key={opening}
              {...pickerProps}
              onOpenLibrary={() => {
                show('library');
              }}
              close={close}
            />
          ),
        )}
      </LazyBoundary>
    </>
  );
}

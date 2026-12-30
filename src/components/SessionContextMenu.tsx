import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import {
  Copy,
  CornerDownRight,
  ChevronRight,
  GitFork,
  Pin,
  PinOff,
  NewTab,
  Archive,
  CircleCheck,
  ClipboardCopy,
  Folder,
  Link,
  List,
  Pencil,
  RotateCcw,
} from '@droidex/icons';
import { Menu } from './ui/Menu';
import type { AnchorPoint } from './ui/usePopoverPosition';
import { copySessionLink, copyText } from '../lib/sessionClipboard';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { PROVIDER_LABELS, sessionResumeCommand } from '../features/providers/providerIdentity';
import type { SessionWorkspaceContext } from '../lib/workspaces';
import type { ProviderKind } from '@droidex/protocol';
import { NestChatSheet, NestChatSubmenu } from './NestChatPicker';
import { inSubmenuCorridor, type Point } from './submenuCorridor';

const MENU_WIDTH = 220;
const SUBMENU_OPEN_DELAY_MS = 100;
const CORRIDOR_SETTLE_MS = 280;

// POSIX single-quote: wrap in '...', escaping embedded quotes as '\''. The
// resume recipe is pasted into a shell, so an unquoted path with spaces (or
// shell metacharacters) would break or execute unintended text.
const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

interface NestOptions {
  appSessionId: string;
  workspaceFor: (cwd: string) => SessionWorkspaceContext;
}

function useNestSubmenu({
  open,
  phone,
  anchorRef,
  onClose,
}: {
  open: boolean;
  phone: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  // null = closed; 0 = hover open (keep focus in menu); > 0 = explicit open.
  const [submenuState, setSubmenuState] = useState<number | null>(null);
  const [phonePickerOpen, setPhonePickerOpen] = useState(false);
  const itemRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const corridorOriginRef = useRef<Point | null>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const submenuOpen = submenuState !== null;
  const focusToken = submenuState ?? 0;

  const clearTimers = useCallback(() => {
    if (openTimerRef.current) clearTimeout(openTimerRef.current);
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    openTimerRef.current = null;
    settleTimerRef.current = null;
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  useEffect(() => {
    if (!open) {
      clearTimers();
      setSubmenuState(null);
      corridorOriginRef.current = null;
    } else {
      setPhonePickerOpen(false);
    }
  }, [open, clearTimers]);

  const openNow = useCallback(() => {
    clearTimers();
    setSubmenuState((state) => (state ?? 0) + 1);
  }, [clearTimers]);

  const scheduleHoverOpen = useCallback(
    (point: Point) => {
      corridorOriginRef.current = point;
      if (submenuOpen || openTimerRef.current) return;
      openTimerRef.current = setTimeout(() => {
        openTimerRef.current = null;
        setSubmenuState(0);
      }, SUBMENU_OPEN_DELAY_MS);
    },
    [submenuOpen],
  );

  const closeSubmenu = useCallback(
    (focusTarget?: HTMLElement | null) => {
      clearTimers();
      if (focusTarget) {
        focusTarget.focus({ preventScroll: true });
      } else if (panelRef.current?.contains(document.activeElement)) {
        itemRef.current?.focus({ preventScroll: true });
      }
      setSubmenuState(null);
    },
    [clearTimers],
  );

  const backToMenu = useCallback(() => {
    clearTimers();
    setSubmenuState(null);
  }, [clearTimers]);

  const finishNest = useCallback(() => {
    closeSubmenu(anchorRef.current);
    onClose();
  }, [closeSubmenu, onClose, anchorRef]);

  const isInside = (target: Node) =>
    (itemRef.current?.contains(target) ?? false) || (panelRef.current?.contains(target) ?? false);

  const cancelPendingOpen = () => {
    if (!openTimerRef.current) return;
    clearTimeout(openTimerRef.current);
    openTimerRef.current = null;
  };

  const onMenuPointerMoveCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    const target = event.target as Node;
    const onTrigger = itemRef.current?.contains(target) ?? false;
    if (!submenuOpen) {
      if (!onTrigger) cancelPendingOpen();
      return;
    }
    if (onTrigger) {
      corridorOriginRef.current = { x: event.clientX, y: event.clientY };
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      // Keep focus in search/list when nudging the pointer over the trigger row.
      if (panelRef.current?.contains(document.activeElement)) event.stopPropagation();
      return;
    }
    if (panelRef.current?.contains(target)) {
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      return;
    }
    const item =
      target instanceof HTMLElement
        ? target.closest<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')
        : null;
    const panelRect = panelRef.current?.getBoundingClientRect();
    const origin = corridorOriginRef.current;
    const point = { x: event.clientX, y: event.clientY };
    if (panelRect && origin && inSubmenuCorridor(point, origin, panelRect)) {
      event.stopPropagation();
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null;
        closeSubmenu(item);
      }, CORRIDOR_SETTLE_MS);
      return;
    }
    closeSubmenu(item);
  };

  const onMenuFocusCapture = (event: FocusEvent<HTMLDivElement>) => {
    const target = event.target as Node;
    if (isInside(target)) return;
    if (target instanceof HTMLElement && target.matches('[role^="menuitem"]')) {
      clearTimers();
      setSubmenuState(null);
    }
  };

  const onTriggerClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (phone) {
      onClose();
      setPhonePickerOpen(true);
      return;
    }
    openNow();
  };

  const onTriggerPointer = (event: PointerEvent<HTMLButtonElement>) => {
    if (phone || event.pointerType === 'touch') return;
    scheduleHoverOpen({ x: event.clientX, y: event.clientY });
  };

  const onTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (phone) return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      openNow();
    } else if (event.key === 'ArrowLeft' && submenuOpen) {
      event.preventDefault();
      event.stopPropagation();
      backToMenu();
    }
  };

  return {
    submenuOpen,
    focusToken,
    phonePickerOpen,
    setPhonePickerOpen,
    itemRef,
    panelRef,
    backToMenu,
    finishNest,
    cancelPendingOpen,
    onMenuPointerMoveCapture,
    onMenuFocusCapture,
    onTriggerClick,
    onTriggerPointer,
    onTriggerKeyDown,
  };
}

interface SessionContextMenuProps {
  open: boolean;
  // The row's actions button, or the right-clicked row with the click point.
  // Either way the anchor takes focus back when the menu closes.
  anchorRef: RefObject<HTMLElement | null>;
  anchorPoint?: AnchorPoint;
  pinned: boolean;
  settled?: boolean;
  onToggleSettled?: () => void;
  // Each absent where it would change nothing the user can see.
  nest?: NestOptions | undefined;
  onMoveToMainList?: (() => void) | undefined;
  // Absent for workspace-less sessions; the Copy working directory row hides.
  cwd?: string;
  // The harness the chat runs on, and the id that harness's own CLI resumes by
  // (vs our appSessionId). Absent until the harness assigns one; the session-id
  // row hides in that case.
  provider?: ProviderKind;
  resumeSessionId?: string;
  // Droid only: the id behind the Factory web link.
  providerSessionId?: string;
  onOpenInTab: () => void;
  onRename: () => void;
  // Absent when the chat cannot be forked right now (a mission, or a turn in
  // progress); the Fork row hides.
  onFork?: () => void;
  onTogglePin: () => void;
  onArchive: () => void;
  onCopyMarkdown: () => void;
  onClose: () => void;
}

// Action menu for a sidebar chat row (right-click or the hover "..." button).
// Organization actions (open/pin/rename/archive) are app-level; the copy actions
// expose the harness's own session so the user can continue it in that
// harness's official CLI, or for Droid in the Factory web app.
export default function SessionContextMenu({
  open,
  anchorRef,
  anchorPoint,
  pinned,
  settled,
  onToggleSettled,
  nest,
  onMoveToMainList,
  cwd,
  provider = 'droid',
  resumeSessionId,
  providerSessionId,
  onOpenInTab,
  onRename,
  onFork,
  onTogglePin,
  onArchive,
  onCopyMarkdown,
  onClose,
}: SessionContextMenuProps) {
  // A phone shows one tab, so a chat cannot open beside the current one.
  const { phone } = useViewportLayout();
  const submenu = useNestSubmenu({ open, phone, anchorRef, onClose });

  return (
    <>
      <Menu
        open={open}
        onClose={onClose}
        anchorRef={anchorRef}
        anchorPoint={anchorPoint}
        label="Chat actions"
        width={MENU_WIDTH}
        // The menu owns the surface, so right-clicking it must not stack the
        // native browser menu over ours.
        onContextMenu={(event) => {
          event.preventDefault();
        }}
        onPointerLeave={submenu.cancelPendingOpen}
        onPointerMoveCapture={submenu.onMenuPointerMoveCapture}
        onFocusCapture={submenu.onMenuFocusCapture}
      >
        {!phone && (
          <Menu.Item icon={NewTab} onSelect={onOpenInTab}>
            Open in new tab
          </Menu.Item>
        )}
        <Menu.Item icon={pinned ? PinOff : Pin} onSelect={onTogglePin}>
          {pinned ? 'Unpin chat' : 'Pin chat'}
        </Menu.Item>
        {nest && (
          <>
            <Menu.Item
              ref={submenu.itemRef}
              icon={CornerDownRight}
              aria-haspopup="dialog"
              aria-expanded={!phone && submenu.submenuOpen}
              className="aria-expanded:before:bg-raised-hover"
              onSelect={() => {
                // Click and keyboard open the side panel without closing the menu.
              }}
              onClick={submenu.onTriggerClick}
              onPointerEnter={submenu.onTriggerPointer}
              onPointerMove={submenu.onTriggerPointer}
              onPointerLeave={submenu.cancelPendingOpen}
              onKeyDown={submenu.onTriggerKeyDown}
            >
              <span className="flex-1 truncate">Nest under</span>
              <ChevronRight className="size-icon-sm shrink-0 text-muted" aria-hidden="true" />
            </Menu.Item>
            {!phone && (
              <NestChatSubmenu
                open={open && submenu.submenuOpen}
                triggerRef={submenu.itemRef}
                panelRef={submenu.panelRef}
                focusToken={submenu.focusToken}
                appSessionId={nest.appSessionId}
                workspaceFor={nest.workspaceFor}
                onBack={submenu.backToMenu}
                onSelectDone={submenu.finishNest}
              />
            )}
          </>
        )}
        {onMoveToMainList && (
          <Menu.Item icon={List} onSelect={onMoveToMainList}>
            Move to main list
          </Menu.Item>
        )}
        <Menu.Item icon={Pencil} onSelect={onRename}>
          Rename chat
        </Menu.Item>
        {onFork && (
          <Menu.Item icon={GitFork} onSelect={onFork}>
            Fork chat
          </Menu.Item>
        )}
        {onToggleSettled && (
          <Menu.Item icon={settled ? RotateCcw : CircleCheck} onSelect={onToggleSettled}>
            {settled ? 'Reopen task' : 'Mark as settled'}
          </Menu.Item>
        )}
        <Menu.Item icon={Archive} onSelect={onArchive}>
          Archive chat
        </Menu.Item>
        <Menu.Divider />
        {phone && <Menu.Label>Copy</Menu.Label>}
        {cwd && (
          <Menu.Item
            icon={Folder}
            onSelect={() => {
              copyText(cwd, 'Working directory copied.');
            }}
          >
            Copy working directory
          </Menu.Item>
        )}
        {resumeSessionId && (
          <Menu.Item
            icon={Copy}
            // Sessions are filed per working directory, so the reliable resume
            // recipe is cd + resume; the toast spells out both, shell-quoted so
            // a path with spaces pastes back intact.
            onSelect={() => {
              const command = sessionResumeCommand(provider, shellQuote(resumeSessionId));
              const resume = cwd ? `cd ${shellQuote(cwd)} && ${command}` : command;
              copyText(
                resumeSessionId,
                `${PROVIDER_LABELS[provider]} session ID copied. Continue in the official CLI: ${resume}`,
              );
            }}
          >
            Copy session ID
          </Menu.Item>
        )}
        {provider === 'droid' && providerSessionId && (
          <Menu.Item
            icon={Link}
            onSelect={() => {
              copySessionLink(providerSessionId);
            }}
          >
            Copy session link
          </Menu.Item>
        )}
        <Menu.Item icon={ClipboardCopy} onSelect={onCopyMarkdown}>
          Copy as Markdown
        </Menu.Item>
      </Menu>
      {phone && nest && (
        <NestChatSheet
          open={submenu.phonePickerOpen}
          anchorRef={anchorRef}
          anchorPoint={anchorPoint}
          appSessionId={nest.appSessionId}
          workspaceFor={nest.workspaceFor}
          onClose={() => {
            submenu.setPhonePickerOpen(false);
          }}
        />
      )}
    </>
  );
}

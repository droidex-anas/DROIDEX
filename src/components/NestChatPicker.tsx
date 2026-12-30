import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useMergeRefs } from '@floating-ui/react';
import {
  canStandAlone,
  chatStarter,
  nestChats,
  nestingLoops,
  type ChatPlaces,
  type SessionSummary,
} from '@droidex/protocol';
import { useStoreApi, type AppState } from '../hooks/useStore';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { chatDisplayTitle, isChatHidden, type ChatMetadataMap } from '../lib/chatMetadata';
import { organizeChat } from '../lib/commands';
import { wrapTabFocus } from '../lib/focusTrap';
import { isListedChat } from '../lib/listedChats';
import { searchItems } from '../lib/searchMatch';
import type { SessionWorkspaceContext } from '../lib/workspaces';
import { cn } from './ui/cn';
import { pushEscapeLayer } from './ui/escapeStack';
import { Input } from './ui/Field';
import { FloatingLayerRoot } from './ui/floatingLayerRoot';
import { ITEM_HIGHLIGHT, ITEM_ROW, Menu } from './ui/Menu';
import { navigationIndex } from './ui/menuKeys';
import { usePicker } from './ui/Picker';
import { Popover } from './ui/Popover';
import { useLayerPresence } from './ui/useLayerPresence';
import { usePopoverPosition, type AnchorPoint } from './ui/usePopoverPosition';
import { useScrolling } from './ui/useScrolling';

// Rows mounted at once; a search reaches the rest.
const SHOWN_CHATS = 50;
const PANEL_WIDTH = 320;
// 6px parent menu padding plus the 4px gap between layers.
const SIDE_OFFSET_PX = 10;

interface TargetsProps {
  appSessionId: string;
  workspaceFor: (cwd: string) => SessionWorkspaceContext;
  /** Non-zero when opened by click or keyboard; incremented to re-focus search. */
  focusToken?: number;
  onSelectDone: () => void;
  onBack?: () => void;
}

/** Side panel anchored beside the "Nest under" row while the chat menu stays open. */
export function NestChatSubmenu({
  open,
  triggerRef,
  panelRef: externalPanelRef,
  focusToken,
  appSessionId,
  workspaceFor,
  onBack,
  onSelectDone,
}: {
  open: boolean;
  triggerRef: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  focusToken: number;
  appSessionId: string;
  workspaceFor: (cwd: string) => SessionWorkspaceContext;
  onBack: () => void;
  onSelectDone: () => void;
}) {
  const innerRef = useRef<HTMLDivElement>(null);
  const mergedRef = useMergeRefs([innerRef, externalPanelRef]);
  const [opening, setOpening] = useState({ open, count: 0 });
  if (opening.open !== open) setOpening({ open, count: opening.count + (open ? 1 : 0) });

  const content = (
    <NestTargets
      key={opening.count}
      appSessionId={appSessionId}
      workspaceFor={workspaceFor}
      focusToken={focusToken}
      onBack={onBack}
      onSelectDone={onSelectDone}
    />
  );
  const presence = useLayerPresence(open, innerRef, content);
  const { setFloating, floatingStyles, side, isPositioned, anchorHidden } = usePopoverPosition({
    open: presence.state !== 'closed',
    anchorRef: triggerRef,
    placement: 'right-start',
    offsetPx: SIDE_OFFSET_PX,
  });

  useEffect(() => {
    if (open && isPositioned && anchorHidden) onBack();
  }, [open, isPositioned, anchorHidden, onBack]);

  // Escape closes only the side panel and returns focus to the trigger row.
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  useLayoutEffect(() => {
    if (!open) return;
    return pushEscapeLayer(() => {
      onBackRef.current();
    });
  }, [open]);

  const layerRoot = useContext(FloatingLayerRoot);
  if (presence.state === 'closed' || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={setFloating}
      style={floatingStyles}
      className="z-popover"
      inert={presence.state === 'closing'}
    >
      <div
        ref={mergedRef}
        role="dialog"
        aria-label="Nest under"
        tabIndex={-1}
        data-side={side}
        data-state={presence.state}
        style={{
          width: `min(${String(PANEL_WIDTH)}px, var(--available-width, ${String(PANEL_WIDTH)}px))`,
        }}
        onContextMenu={(event) => {
          event.preventDefault();
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (!event.defaultPrevented) wrapTabFocus(event, innerRef.current);
        }}
        className={cn(
          'floating-layer flex flex-col overflow-hidden rounded-lg bg-raised shadow-lg outline-none',
          isPositioned ? 'floating-layer-enter' : 'opacity-0',
        )}
      >
        {presence.content}
      </div>
    </div>,
    layerRoot ?? document.body,
  );
}

/** Standalone sheet/popover picker used on phones where no side panel fits. */
export function NestChatSheet({
  open,
  anchorRef,
  anchorPoint,
  appSessionId,
  workspaceFor,
  onClose,
}: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  anchorPoint?: AnchorPoint;
  appSessionId: string;
  workspaceFor: (cwd: string) => SessionWorkspaceContext;
  onClose: () => void;
}) {
  return (
    <Popover
      open={open}
      onClose={onClose}
      anchorRef={anchorRef}
      anchorPoint={anchorPoint}
      label="Nest under"
      width={PANEL_WIDTH}
    >
      <NestTargets appSessionId={appSessionId} workspaceFor={workspaceFor} onSelectDone={onClose} />
    </Popover>
  );
}

function NestTargets({
  appSessionId,
  workspaceFor,
  focusToken = 0,
  onSelectDone,
  onBack,
}: TargetsProps) {
  const store = useStoreApi();
  const { touch } = useViewportLayout();
  // Read once per opening, so the list holds still while chats work.
  const [targets] = useState(() => nestTargets(store.getState(), appSessionId, workspaceFor));
  const [query, setQuery] = useState('');
  const [entered, setEntered] = useState(focusToken > 0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  useScrolling(listRef);

  const matches = searchItems(query, targets, ({ title, workspace }) => [title, workspace]);
  const shown = matches.slice(0, SHOWN_CHATS);
  const start = shown.length > 0 && (entered || query.length > 0) ? 0 : -1;
  const picker = usePicker(shown.length, start);

  // Focus the search field when opened by click or keyboard (never on hover,
  // and never on touch so the on-screen keyboard waits for a tap).
  useEffect(() => {
    if (focusToken <= 0 || touch) return;
    setEntered(true);
    searchRef.current?.focus({ preventScroll: true });
  }, [focusToken, touch]);

  useEffect(() => {
    if (picker.active >= 0) {
      document
        .getElementById(`${listId}-${String(picker.active)}`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  }, [listId, picker.active]);

  const selectChat = (targetId: string) => {
    onSelectDone();
    organizeChat(appSessionId, { kind: 'nest', under: targetId });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowLeft' && onBack) {
      if (!hasCaretOffset(event.target)) {
        event.preventDefault();
        onBack();
      }
      return;
    }
    if (event.key === 'Enter') {
      const choice = picker.active >= 0 ? shown[picker.active] : undefined;
      if (!choice) return;
      event.preventDefault();
      selectChat(choice.chat.appSessionId);
      return;
    }
    if (isInputEdgeKey(event)) return;
    const next = navigationIndex(event.key, picker.active, shown.length);
    if (next === null) return;
    event.preventDefault();
    picker.move(next);
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={handleKeyDown}
      onPointerEnter={(event) => {
        if (event.pointerType === 'touch') return;
        if (document.activeElement !== searchRef.current) {
          searchRef.current?.focus({ preventScroll: true });
        }
      }}
    >
      <div className="flex shrink-0 items-center px-3.5 py-2.5">
        <Input
          ref={searchRef}
          variant="embedded"
          value={query}
          onChange={(event) => {
            setEntered(true);
            picker.restart();
            setQuery(event.target.value);
          }}
          placeholder="Search chats"
          aria-label="Search chats"
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={
            picker.active < 0 ? undefined : `${listId}-${String(picker.active)}`
          }
          spellCheck={false}
          className="w-full"
        />
      </div>
      <div className="h-px shrink-0 bg-divider" aria-hidden="true" />
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label="Chats"
        tabIndex={-1}
        className="scroll-fade-y-end max-h-72 min-h-0 flex-1 overflow-y-auto py-1.5 pl-1.5 outline-none"
      >
        {shown.map(({ chat, title, workspace }, index) => {
          const active = index === picker.active;
          return (
            <div
              key={chat.appSessionId}
              id={`${listId}-${String(index)}`}
              role="option"
              aria-selected={active}
              data-highlighted={active || undefined}
              onMouseDown={(event) => {
                // Keeps focus in the search input while clicking an option.
                event.preventDefault();
              }}
              onMouseMove={() => {
                if (!active) picker.move(index);
              }}
              onClick={() => {
                selectChat(chat.appSessionId);
              }}
              className={cn(ITEM_ROW, 'cursor-pointer text-primary', ITEM_HIGHLIGHT.active)}
            >
              <span className="flex min-w-0 flex-1 items-baseline gap-3">
                <span className="min-w-0 flex-1 truncate" title={title}>
                  {title}
                </span>
                {workspace && (
                  <span
                    className="max-w-28 shrink-0 truncate text-right text-caption text-muted"
                    title={workspace}
                  >
                    {workspace}
                  </span>
                )}
              </span>
            </div>
          );
        })}
        {matches.length === 0 && (
          <Menu.Note>
            {targets.length === 0 ? 'No other chats available' : 'No chats match'}
          </Menu.Note>
        )}
        {matches.length > shown.length && <Menu.Note>Search to find older chats</Menu.Note>}
      </div>
    </div>
  );
}

function hasCaretOffset(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement &&
    ((target.selectionStart ?? 0) > 0 || (target.selectionEnd ?? 0) > 0)
  );
}

function isInputEdgeKey(event: KeyboardEvent<HTMLDivElement>): boolean {
  return event.target instanceof HTMLInputElement && (event.key === 'Home' || event.key === 'End');
}

/** The rows of the main list a chat can go under, newest first. */
function nestTargets(
  state: Pick<AppState, 'sessions' | 'chatMetadata'>,
  appSessionId: string,
  workspaceFor: (cwd: string) => SessionWorkspaceContext,
) {
  const sessions: Partial<Record<string, SessionSummary>> = state.sessions;
  const metadata: Partial<ChatMetadataMap> = state.chatMetadata;
  const places: ChatPlaces<SessionSummary> = {
    organization: (id) => metadata[id],
    isFolderOpen: (chat) => workspaceFor(chat.cwd).kind !== 'folder',
  };
  const listed = Object.values(state.sessions)
    .filter((chat) => isListedChat(chat) && !isChatHidden(metadata[chat.appSessionId]))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const { rows, nested } = nestChats(listed, places);
  return rows
    .filter(
      (row) =>
        canStandAlone(row, places) &&
        !nested.get(row.appSessionId)?.some((chat) => chat.appSessionId === appSessionId) &&
        !nestingLoops(appSessionId, row.appSessionId, places.organization, (id) =>
          chatStarter(sessions[id]),
        ),
    )
    .map((chat) => {
      const workspace = workspaceFor(chat.cwd);
      return {
        chat,
        title: chatDisplayTitle(chat, metadata[chat.appSessionId]),
        workspace: workspace.kind === 'none' ? '' : workspace.workspaceName,
      };
    });
}

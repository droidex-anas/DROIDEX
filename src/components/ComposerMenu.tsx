import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { PickedMark } from './ui/PickedMark';
import { createPortal } from 'react-dom';

import { Component, FileText, Frame, type IconComponent } from '@droidex/icons';

import { CatalogRowIcon } from './composer/CatalogRowIcon';
import { frameSizeLabel } from '../features/canvas/canvasGeometry';
import { catalogLabel, rowScope, type MenuEntry, type MenuItem } from './composer/menuItems';
import { inlineCardMotion } from './inlineCardMotion';
import { ITEM_HIGHLIGHT, ITEM_ROW, Menu } from './ui/Menu';
import { Tooltip } from './ui/Tooltip';
import type { SkillInfo } from '@droidex/protocol';

/** One of DROIDEX's own commands, run on the client instead of sent to the agent. */
export interface SlashCommand {
  /** Stored with its `/` trigger for matching; the menu shows the bare name. */
  cmd: string;
  desc: string;
  icon: IconComponent;
  /** Hides the harness's own command of the same name, which this one replaces. */
  supersedesHarnessCommand?: boolean;
  run: () => void;
}

const ICON = 'size-icon-md shrink-0 text-muted';

function basename(p: string): string {
  const i = p.lastIndexOf('/');
  return i >= 0 ? p.slice(i + 1) : p;
}

function dirname(p: string): string {
  const i = p.lastIndexOf('/');
  return i > 0 ? p.slice(0, i) : '';
}

// A plugin's skills sit under its name and mark, so the rows themselves can keep
// the skill glyph and still read as the plugin's.
function GroupHeading({ text, plugin }: { text: string; plugin: SkillInfo | null }) {
  return (
    <Menu.Label className="flex items-center gap-2 pt-2">
      {plugin && <CatalogRowIcon item={plugin} className="size-icon-sm shrink-0" />}
      <span className="truncate">{text}</span>
    </Menu.Label>
  );
}

function Row({
  active,
  marked,
  onHover,
  onRun,
  children,
}: {
  active: boolean;
  /** Already staged on the draft, so the row says so instead of looking idle. */
  marked: boolean;
  onHover: () => void;
  onRun: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  // Arrow keys move the highlight while focus stays in the draft, so the panel
  // has to bring the highlighted row into view itself.
  useLayoutEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  // Mouse users run the row on mousedown (preventDefault keeps focus in the
  // draft). Keyboard and assistive-technology activation fire click with detail
  // 0 and no preceding mousedown, so run the row there too without
  // double-firing for mouse users.
  const runOnKeyboardClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.detail === 0) onRun();
  };
  return (
    <button
      ref={ref}
      onMouseEnter={onHover}
      onMouseDown={(e) => {
        // A context or middle click must not run a command.
        if (e.button !== 0) return;
        e.preventDefault();
        onRun();
      }}
      onClick={runOnKeyboardClick}
      data-highlighted={active || undefined}
      className={`${ITEM_ROW} min-w-0 text-primary focus-visible:before:bg-raised-hover ${ITEM_HIGHLIGHT.active}`}
    >
      {children}
      {marked && <PickedMark label="Added" />}
    </button>
  );
}

// A name cut short by the row's width still reads in full on hover.
function Name({ children }: { children: string }) {
  return (
    <Tooltip label={children} className="min-w-0 max-w-full align-bottom">
      <span className="min-w-0 truncate">{children}</span>
    </Tooltip>
  );
}

// Every row is the shared menu row: an icon, the name as it is typed, and what
// it does beside it.
function RowBody({ item, staged }: { item: MenuItem; staged: boolean }) {
  if (item.type === 'command') {
    const Icon = item.command.icon;
    return (
      <>
        <Icon className={ICON} />
        <Menu.Text description={item.command.desc}>
          <Name>{item.command.cmd.slice(1)}</Name>
        </Menu.Text>
      </>
    );
  }
  if (item.type === 'file') {
    return (
      <>
        <FileText className={ICON} />
        {/* The folder, not the path again: a root file's name would show twice. */}
        <Menu.Text description={staged ? `Attached · ${item.path}` : dirname(item.path)}>
          <Name>{basename(item.path)}</Name>
        </Menu.Text>
      </>
    );
  }
  if (item.type === 'frame') {
    return (
      <>
        <Frame className={ICON} />
        <Menu.Text
          description={<span className="tabular-nums">{frameSizeLabel(item.frame.rect)}</span>}
        >
          <Name>{item.frame.name}</Name>
        </Menu.Text>
      </>
    );
  }
  if (item.type === 'component') {
    return (
      <>
        <Component className={ICON} />
        <Menu.Text description={item.entry.note}>
          <Name>{item.entry.name}</Name>
        </Menu.Text>
      </>
    );
  }
  const { item: row } = item;
  return (
    <>
      <CatalogRowIcon item={row} />
      <Menu.Text description={row.description}>
        <Name>
          {row.argumentHint ? `${catalogLabel(row)} ${row.argumentHint}` : catalogLabel(row)}
        </Name>
      </Menu.Text>
      {/* A skill's source is worth saying. A command's system scope only repeats
          the harness section; a plugin scope still names where it came from. */}
      {(row.kind === 'skill' || (row.kind === 'command' && rowScope(row) !== 'system')) && (
        <Menu.Meta>{rowScope(row)}</Menu.Meta>
      )}
    </>
  );
}

interface ComposerMenuProps {
  open: boolean;
  /** Visible editor box the menu anchors to. */
  anchorRef: RefObject<HTMLElement | null>;
  entries: MenuEntry[];
  /** The highlighted row, tracked by key so landing rows cannot move it. */
  activeKey: string | null;
  /** Rows already staged on the draft: skills, plugins, apps, attached files. */
  stagedKeys: ReadonlySet<string>;
  onHoverRow: (key: string) => void;
  onRunRow: (item: MenuItem) => void;
}

// The composer's / and @ menu: the bound harness's commands, skills, plugins and
// apps beside DROIDEX's own commands, the repository's files and the chat's
// canvas frames and kit components, in one keyboard-navigable list. Rendering
// only — trigger detection, which rows the harness offers, and keyboard
// handling stay in PromptInput and menuItems.
//
// The panel stays mounted while a harness's catalog lands in pieces: entries are
// keyed, so a row that arrives lands where it belongs without disturbing the
// query, the highlight, or the rows already painted. Rows paint at once — a
// per-row fade left rows blank and the panel looking empty whenever a query
// narrowed the list.
// The menu opens above the composer, which the bottom-docked chat layout has
// room for. A vertically centered composer (the welcome screen) can leave less
// viewport above than the menu is tall, so the panel measures the real space
// on both sides of its anchor: it flips below when that side has more room,
// and its height is always clamped so no row clips past the window edges.
const MENU_MAX_HEIGHT_PX = 320;
// If a split tile leaves less room than this around the editor, measure against
// the outer shell/viewport instead so the portaled menu stays usable.
const MIN_TILE_ROOM_PX = 140;
const VIEWPORT_SAFE_MARGIN_PX = 8;
const ANCHOR_GAP_PX = 8;

interface MenuPlacement {
  side: 'above' | 'below';
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  maxHeightPx: number;
}

function findVerticalClips(anchor: HTMLElement): {
  inner: HTMLElement | null;
  outer: HTMLElement | null;
} {
  let inner: HTMLElement | null = null;
  let outer: HTMLElement | null = null;
  for (let node = anchor.parentElement; node && node !== document.body; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === 'hidden' || overflowY === 'auto' || overflowY === 'scroll') {
      inner ??= node;
      outer = node;
    }
  }
  return { inner, outer };
}

function computePlacement(
  rect: DOMRect,
  innerClip: DOMRect | null,
  outerClip: DOMRect | null,
): MenuPlacement {
  const viewportHeight = window.innerHeight;
  const viewportWidth = window.innerWidth;
  const boundsOf = (clip: DOMRect | null) => ({
    top: clip ? Math.max(0, clip.top) : 0,
    bottom: clip ? Math.min(viewportHeight, clip.bottom) : viewportHeight,
  });

  const measureIn = (topBound: number, bottomBound: number) => {
    const clampedTop = Math.min(Math.max(rect.top, topBound), bottomBound);
    const clampedBottom = Math.min(Math.max(rect.bottom, topBound), bottomBound);
    const abovePx = clampedTop - topBound - VIEWPORT_SAFE_MARGIN_PX - ANCHOR_GAP_PX;
    const belowPx = bottomBound - clampedBottom - VIEWPORT_SAFE_MARGIN_PX - ANCHOR_GAP_PX;
    return { clampedTop, clampedBottom, abovePx, belowPx };
  };

  const innerBounds = boundsOf(innerClip);
  let measured = measureIn(innerBounds.top, innerBounds.bottom);
  if (Math.max(measured.abovePx, measured.belowPx) < MIN_TILE_ROOM_PX) {
    const outerBounds = boundsOf(outerClip);
    const expanded = measureIn(outerBounds.top, outerBounds.bottom);
    if (
      Math.max(expanded.abovePx, expanded.belowPx) > Math.max(measured.abovePx, measured.belowPx)
    ) {
      measured = expanded;
    }
  }

  const side =
    measured.abovePx >= MENU_MAX_HEIGHT_PX || measured.abovePx >= measured.belowPx
      ? 'above'
      : 'below';
  const room = side === 'above' ? measured.abovePx : measured.belowPx;
  const maxHeightPx = Math.max(0, Math.min(MENU_MAX_HEIGHT_PX, room));
  const width = Math.max(0, Math.min(rect.width, viewportWidth - VIEWPORT_SAFE_MARGIN_PX * 2));
  const left = Math.min(
    Math.max(rect.left, VIEWPORT_SAFE_MARGIN_PX),
    Math.max(VIEWPORT_SAFE_MARGIN_PX, viewportWidth - VIEWPORT_SAFE_MARGIN_PX - width),
  );

  return side === 'above'
    ? {
        side,
        left,
        width,
        bottom: viewportHeight - measured.clampedTop + ANCHOR_GAP_PX,
        maxHeightPx,
      }
    : {
        side,
        left,
        width,
        top: measured.clampedBottom + ANCHOR_GAP_PX,
        maxHeightPx,
      };
}

export default function ComposerMenu({
  open,
  anchorRef,
  entries,
  activeKey,
  stagedKeys,
  onHoverRow,
  onRunRow,
}: ComposerMenuProps) {
  const reduceMotion = useReducedMotion();
  const motionProps = inlineCardMotion(reduceMotion);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);

  useLayoutEffect(() => {
    if (!open) return undefined;
    const anchor = anchorRef.current;
    if (!anchor) return undefined;

    const { inner, outer } = findVerticalClips(anchor);
    const measure = () => {
      const next = computePlacement(
        anchor.getBoundingClientRect(),
        inner?.getBoundingClientRect() ?? null,
        outer && outer !== inner ? outer.getBoundingClientRect() : null,
      );
      setPlacement((current) =>
        current?.side === next.side &&
        current.left === next.left &&
        current.width === next.width &&
        current.top === next.top &&
        current.bottom === next.bottom &&
        current.maxHeightPx === next.maxHeightPx
          ? current
          : next,
      );
    };
    let frame = 0;
    const scheduleMeasure = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    measure();
    // Typing a multiline draft or resizing a split tile moves or grows the
    // editor while the menu stays open; follow both and any ancestor scroll.
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(anchor);
    if (inner) observer?.observe(inner);
    // A phone keyboard resizes only the visual viewport on iOS, and the
    // composer moves up above it without changing size.
    window.addEventListener('resize', scheduleMeasure);
    window.addEventListener('scroll', scheduleMeasure, true);
    window.visualViewport?.addEventListener('resize', scheduleMeasure);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', scheduleMeasure);
      window.removeEventListener('scroll', scheduleMeasure, true);
      window.visualViewport?.removeEventListener('resize', scheduleMeasure);
    };
  }, [open, anchorRef, entries.length]);

  const panel = (
    <AnimatePresence>
      {open && placement && (
        <motion.div
          {...motionProps}
          style={{
            left: placement.left,
            width: placement.width,
            top: placement.top,
            bottom: placement.bottom,
            maxHeight: placement.maxHeightPx,
          }}
          className="floating-layer fixed z-popover overflow-y-auto overscroll-contain rounded-lg bg-raised py-1.5 pl-1.5 shadow-lg"
        >
          {entries.map((entry, i) => {
            if (entry.kind === 'section') {
              return (
                <Menu.Label key={entry.key} className={i === 0 ? undefined : 'pt-3'}>
                  {entry.text}
                </Menu.Label>
              );
            }
            if (entry.kind === 'group') {
              return <GroupHeading key={entry.key} text={entry.text} plugin={entry.plugin} />;
            }
            const staged = stagedKeys.has(entry.key);
            return (
              <Row
                key={entry.key}
                active={entry.key === activeKey}
                marked={staged && entry.item.type !== 'file'}
                onHover={() => {
                  onHoverRow(entry.key);
                }}
                onRun={() => {
                  onRunRow(entry.item);
                }}
              >
                <RowBody item={entry.item} staged={staged} />
              </Row>
            );
          })}
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (typeof document === 'undefined') return panel;
  return createPortal(panel, document.body);
}

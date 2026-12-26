import { useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  CornerDownLeft,
  Globe,
  Lock,
  Maximize,
  Minimize,
  MousePointer,
  PenLine,
  RefreshCw,
  Search,
} from '@droidex/icons';
import { describeLink } from '../../lib/linkPresentation';
import { Button } from '../ui/Button';
import { PanelHeader } from '../ui/PanelHeader';
import { Tooltip } from '../ui/Tooltip';
import { useEscapeLayer } from '../ui/useEscapeLayer';
import { WorkspaceHeaderButton } from '../WorkspaceHeaderButton';
import { LinkBadge } from '../transcript/LinkBadge';
import { browserAddressValue } from './browserUrlSafety';
import { normalizeUrl, SEARCH_URL } from './browserViewport';

interface BrowserToolbarProps {
  urlInputRef: RefObject<HTMLInputElement | null>;
  urlInput: string;
  /** The address of the page shown, which names its site and its lock. */
  pageUrl: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  designMode: boolean;
  designModeDisabled?: boolean;
  pencilMode: boolean;
  expanded?: boolean;
  /** Whose sign-ins the page has. */
  profile?: ReactNode;
  onUrlInputChange: (value: string) => void;
  onUrlInputReset: () => void;
  onOpen: () => void;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
  onToggleDesignMode: () => void;
  onTogglePencilMode: () => void;
  onToggleExpanded?: () => void;
}

// The panel header with an address for its title: navigation on the left, the
// design tools and the pane's size on the right. It has no tone of its own, so
// it and the tabs over it read as one bar with the page under them.
export function BrowserToolbar({
  urlInputRef,
  urlInput,
  pageUrl,
  canGoBack,
  canGoForward,
  loading,
  designMode,
  designModeDisabled,
  pencilMode,
  expanded,
  profile,
  onUrlInputChange,
  onUrlInputReset,
  onOpen,
  onGoBack,
  onGoForward,
  onReload,
  onToggleDesignMode,
  onTogglePencilMode,
  onToggleExpanded,
}: BrowserToolbarProps) {
  return (
    <PanelHeader
      className="relative"
      leading={
        <div className="-ml-1.5 flex shrink-0 items-center gap-1">
          <WorkspaceHeaderButton
            label="Back: return to the previous page (⌘[)"
            icon={ArrowLeft}
            disabled={!canGoBack || loading}
            onClick={onGoBack}
          />
          <WorkspaceHeaderButton
            label="Forward: go to the next page in history (⌘])"
            icon={ArrowRight}
            disabled={!canGoForward || loading}
            onClick={onGoForward}
          />
          <WorkspaceHeaderButton
            label={loading ? 'Loading page' : 'Reload: refresh the current page (⌘R)'}
            icon={RefreshCw}
            loading={loading}
            onClick={onReload}
          />
        </div>
      }
      field={
        <AddressBar
          inputRef={urlInputRef}
          value={urlInput}
          pageUrl={pageUrl}
          onChange={onUrlInputChange}
          onReset={onUrlInputReset}
          onOpen={onOpen}
        />
      }
    >
      <div className="flex shrink-0 items-center gap-1">
        {profile}
        <div role="group" aria-label="Design tools" className="flex items-center gap-1">
          <WorkspaceHeaderButton
            label={
              designModeDisabled
                ? 'Select a chat before using Design Mode'
                : 'Design Mode: select components or drag over text, then describe a UI change'
            }
            icon={MousePointer}
            pressed={designMode}
            disabled={designModeDisabled}
            onClick={onToggleDesignMode}
          />
          <WorkspaceHeaderButton
            label={
              designModeDisabled
                ? 'Select a chat before sketching'
                : 'Annotate: sketch a region or mark up the page for Droid (D)'
            }
            icon={PenLine}
            pressed={designMode && pencilMode}
            disabled={designModeDisabled}
            onClick={onTogglePencilMode}
          />
        </div>
        {onToggleExpanded && (
          <WorkspaceHeaderButton
            label={
              expanded
                ? 'Collapse: return the browser to the utility pane'
                : 'Expand: use the full workspace for the browser'
            }
            icon={expanded ? Minimize : Maximize}
            onClick={onToggleExpanded}
          />
        )}
      </div>

      <LoadingBar loading={loading} />
    </PanelHeader>
  );
}

// The omnibox: the site's icon, its address read as host and path, and a lock
// for https. Editing shows the full address, selected, and a go button; Esc
// puts back the page's address.
export function AddressBar({
  inputRef,
  value,
  pageUrl,
  onChange,
  onReset,
  onOpen,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  pageUrl: string;
  onChange: (value: string) => void;
  onReset: () => void;
  onOpen: () => void;
}) {
  const link = useMemo(() => describeLink(pageUrl), [pageUrl]);
  const secure = link !== null && /^https:/i.test(pageUrl);
  // Typed text that will run a search shows the search icon, not the page's.
  const searching =
    value !== browserAddressValue(pageUrl) && normalizeUrl(value).startsWith(SEARCH_URL);
  // A click that focuses the field selects the address instead of placing the caret.
  const selectOnRelease = useRef(false);
  const [editing, setEditing] = useState(false);
  useEscapeLayer(editing, () => {
    onReset();
    inputRef.current?.blur();
  });

  return (
    <form
      className="group mx-auto flex h-control-sm min-w-0 max-w-2xl flex-1 items-center gap-2 rounded-full bg-elevated pl-3 transition-colors duration-150 ease-out hover:bg-raised-hover focus-within:!bg-raised motion-reduce:transition-none"
      onSubmit={(event) => {
        event.preventDefault();
        onOpen();
      }}
    >
      {searching ? (
        <Search className="size-icon-sm shrink-0 text-muted" />
      ) : link ? (
        <LinkBadge key={link.host} link={link} className="size-icon-sm shrink-0" />
      ) : (
        <Globe className="size-icon-sm shrink-0 text-muted" />
      )}
      <span className="relative h-full min-w-0 flex-1">
        <input
          ref={inputRef}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          onMouseDown={(event) => {
            selectOnRelease.current = document.activeElement !== event.currentTarget;
          }}
          onMouseUp={(event) => {
            if (selectOnRelease.current) event.preventDefault();
            selectOnRelease.current = false;
          }}
          onFocus={(event) => {
            event.currentTarget.select();
            setEditing(true);
          }}
          onBlur={() => {
            setEditing(false);
          }}
          spellCheck={false}
          className="peer absolute inset-0 h-full w-full min-w-0 bg-transparent text-body text-transparent outline-none placeholder:text-muted focus:text-primary"
          placeholder="Search or enter address"
          aria-label="Browser address"
        />
        <AddressText value={value} />
      </span>
      {secure && (
        <span
          role="img"
          aria-label="Secure connection"
          className="grid size-control-sm shrink-0 place-items-center text-muted group-focus-within:hidden"
        >
          <Lock className="size-icon-sm" />
        </span>
      )}
      <Tooltip label="Open address (↵)" className="hidden shrink-0 group-focus-within:inline-flex">
        <Button
          type="submit"
          variant="ghost"
          size="sm"
          shape="round"
          icon={CornerDownLeft}
          aria-label="Open address"
          // Pressing it keeps the field focused, so the button stays to be clicked.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
        />
      </Tooltip>
    </form>
  );
}

// An http(s) address reads as its site and the quieter rest, without the
// scheme; anything else, such as text not yet opened, reads as typed.
function AddressText({ value }: { value: string }) {
  const web = /^https?:\/\/([^/?#]*)(.*)$/i.exec(value);
  const host = web ? web[1] : value;
  const rest = web && web[2] !== '/' ? web[2] : '';
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 flex items-center overflow-hidden whitespace-nowrap text-body peer-focus:invisible"
    >
      <span className="truncate">
        <span className="font-medium text-primary">{host}</span>
        <span className="text-muted">{rest}</span>
      </span>
    </span>
  );
}

// A slim bar along the toolbar's foot while a page loads: it eases most of
// the way, then fills and fades as the page arrives. Reduced motion shows it
// whole and only fades it.
function LoadingBar({ loading }: { loading: boolean }) {
  const still = useReducedMotion();
  return (
    <AnimatePresence>
      {loading && (
        <motion.div
          key="loading"
          aria-hidden
          className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 origin-left bg-accent"
          initial={{ scaleX: still ? 1 : 0, opacity: still ? 0.6 : 1 }}
          animate={{
            scaleX: still ? 1 : 0.85,
            transition: { duration: still ? 0 : 6, ease: [0.1, 0.8, 0.2, 1] },
          }}
          exit={{
            scaleX: 1,
            opacity: 0,
            transition: { scaleX: { duration: 0.2 }, opacity: { duration: 0.25, delay: 0.15 } },
          }}
        />
      )}
    </AnimatePresence>
  );
}

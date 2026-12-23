import { lazy, useCallback, useRef, useState, type MouseEvent } from 'react';
import { shallowEqual, useStoreDispatch, useStoreSelector, type Action } from '../hooks/useStore';
import { bindLazySurfaceIntent } from '../lib/chunkPreloader';
import { isEmbedded } from '../lib/embed';
import { opensInNewTab } from '../lib/shortcuts';
import { toast } from '../lib/toast';
import {
  loadNavLayout,
  saveNavLayout,
  type NavItem,
  type NavLayout,
} from '../lib/sidebarNavLayout';
import type { ViewPage } from '../features/tabs/tabStrip';
import { resolvePrWorkspaceCwd } from '../features/pull-requests/lib/prWorkspaceCwd';
import {
  Automation,
  Books,
  Ellipsis,
  GitPullRequest,
  SlidersHorizontal,
  SquareTerminal,
  type IconComponent,
} from '@droidex/icons';
import { Row } from './ui/Row';
import { Menu } from './ui/Menu';
import { Badge } from './ui/Badge';
import { LazyBoundary } from './ui/LazyBoundary';

// Loaded once More opens, so it is ready by the time its item is picked.
const loadNavEditor = () => import('./SidebarNavEditor');
const SidebarNavEditor = lazy(async () => ({ default: (await loadNavEditor()).SidebarNavEditor }));

// The names the editor lists; the outside-agent row names the agent waiting.
const NAV: Record<NavItem, { label: string; icon: IconComponent }> = {
  'pull-requests': { label: 'Pull requests', icon: GitPullRequest },
  automations: { label: 'Automations', icon: Automation },
  library: { label: 'Library', icon: Books },
  'outside-secrets': { label: 'Outside agents', icon: SquareTerminal },
};

// Pointing at a row warms its view's code. Module-level so the ref callbacks
// keep one identity and bind once per mount.
const LAZY_INTENT: Partial<Record<NavItem, (row: HTMLButtonElement | null) => () => void>> = {
  automations: (row) => bindLazySurfaceIntent('automations', row),
  library: (row) => bindLazySurfaceIntent('library', row),
};

export function SidebarNavigation() {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector((current) => {
    const activeSession = current.activeAppSessionId
      ? current.sessions[current.activeAppSessionId]
      : null;
    return {
      activeSession,
      mainView: current.mainView,
      prWorkspaceCwd: current.prWorkspaceCwd,
      workspaceCwds: current.workspaceCwds,
    };
  }, shallowEqual);
  // An agent outside DROIDEX waiting on a secret (secrets/OutsideSecrets.tsx).
  const outside = useStoreSelector(
    (current) => ({
      name: current.outsideSecrets.at(0)?.agent.name,
      waiting: current.outsideSecrets.length,
    }),
    (a, b) => a.name === b.name && a.waiting === b.waiting,
  );
  const [layout, setLayout] = useState(loadNavLayout);
  const [editing, setEditing] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  // Stable, so the editor's Escape layer is pushed once.
  const finishEditing = useCallback(() => {
    setEditing(false);
    requestAnimationFrame(() => moreRef.current?.focus());
  }, []);

  if (isEmbedded()) return null;

  // Shown only once saved, so what the sidebar shows is what the next launch loads.
  const changeLayout = (next: NavLayout) => {
    if (saveNavLayout(next)) setLayout(next);
    else
      toast.error('Could not save the sidebar layout. Check available disk space and try again.');
  };
  const closeMore = () => {
    setMoreOpen(false);
  };

  // A primary-modifier or middle click gives the view its own tab, then shows
  // it there.
  const show = (page: ViewPage, navigation: Action, newTab: boolean) => {
    if (newTab) dispatch({ type: 'OPEN_TAB', page });
    dispatch(navigation);
  };
  const open: Record<NavItem, (newTab: boolean) => void> = {
    'pull-requests': (newTab) => {
      const cwd = resolvePrWorkspaceCwd({
        boundCwd: state.prWorkspaceCwd,
        activeCwd: state.activeSession?.cwd,
        workspaceKind: state.activeSession?.workspaceKind,
        workspaceCwds: state.workspaceCwds,
      });
      show({ kind: 'pull-requests' }, { type: 'OPEN_PULL_REQUESTS', cwd }, newTab);
    },
    automations: (newTab) => {
      show({ kind: 'automations' }, { type: 'OPEN_AUTOMATIONS' }, newTab);
    },
    library: (newTab) => {
      show({ kind: 'library' }, { type: 'OPEN_LIBRARY' }, newTab);
    },
    'outside-secrets': () => {
      dispatch({ type: 'SHOW_OUTSIDE_SECRETS', shown: true });
    },
  };
  // Other auxiliary buttons (right click) do nothing.
  const openFromRow = (item: NavItem) => (event: MouseEvent) => {
    const newTab = opensInNewTab(event);
    if (event.button !== 0 && !newTab) return;
    open[item](newTab);
  };
  // The outside-agent row shows only while an agent waits.
  const present = (item: NavItem) => item !== 'outside-secrets' || outside.name !== undefined;
  const label = (item: NavItem) =>
    item === 'outside-secrets' && outside.name ? `${outside.name} is waiting` : NAV[item].label;
  const waitingBadge = (
    <Badge tone="warning" className="-my-0.5 tabular-nums">
      {outside.waiting}
    </Badge>
  );
  const shown = layout.order.filter((item) => present(item) && !layout.hidden.includes(item));
  const tucked = layout.order.filter((item) => present(item) && layout.hidden.includes(item));

  if (editing) {
    return (
      <LazyBoundary
        onError={() => {
          setEditing(false);
          toast.error('The sidebar editor could not load. Reload the window to try again.');
        }}
      >
        <SidebarNavEditor
          layout={layout}
          items={NAV}
          onChange={changeLayout}
          onDone={finishEditing}
        />
      </LazyBoundary>
    );
  }

  const iconOf = (item: NavItem) => {
    const Icon = NAV[item].icon;
    return <Icon className="size-icon-md" />;
  };

  return (
    <>
      {shown.map((item) => {
        const active = state.mainView === item;
        return (
          <Row
            key={item}
            ref={LAZY_INTENT[item]}
            data-testid={`${item}-nav`}
            aria-current={active ? 'page' : undefined}
            icon={iconOf(item)}
            label={label(item)}
            trailing={item === 'outside-secrets' ? waitingBadge : undefined}
            active={active}
            onClick={openFromRow(item)}
            onAuxClick={openFromRow(item)}
            onMouseDown={preventAutoscroll}
          />
        );
      })}
      <Row
        ref={moreRef}
        icon={<Ellipsis className="size-icon-md" />}
        label="More"
        aria-haspopup="menu"
        aria-expanded={moreOpen}
        // A hidden agent still waiting is not lost behind More.
        trailing={tucked.includes('outside-secrets') ? waitingBadge : undefined}
        active={tucked.some((item) => state.mainView === item)}
        onClick={() => {
          void loadNavEditor().catch(() => undefined);
          setMoreOpen(!moreOpen);
        }}
      />
      <Menu
        open={moreOpen}
        onClose={closeMore}
        anchorRef={moreRef}
        placement="right-start"
        label="More"
        width={240}
      >
        {tucked.map((item) => (
          <Menu.Item
            key={item}
            icon={NAV[item].icon}
            onSelect={() => {
              open[item](false);
            }}
          >
            <span className="min-w-0 flex-1 truncate">{label(item)}</span>
            {item === 'outside-secrets' && <Menu.Meta>{outside.waiting}</Menu.Meta>}
          </Menu.Item>
        ))}
        {tucked.length > 0 && <Menu.Divider />}
        <Menu.Item
          icon={SlidersHorizontal}
          onSelect={() => {
            setEditing(true);
          }}
        >
          Customize sidebar
        </Menu.Item>
      </Menu>
    </>
  );
}

// A middle press would otherwise start the browser's autoscroll.
function preventAutoscroll(event: MouseEvent) {
  if (event.button === 1) event.preventDefault();
}

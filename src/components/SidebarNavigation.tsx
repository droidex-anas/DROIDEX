import { lazy, useRef, useState, type MouseEvent, type ReactElement } from 'react';
import { shallowEqual, useStoreDispatch, useStoreSelector, type Action } from '../hooks/useStore';
import { bindLazySurfaceIntent, preloadLazySurface } from '../lib/chunkPreloader';
import { isEmbedded } from '../lib/embed';
import { opensInNewTab } from '../lib/shortcuts';
import { toast } from '../lib/toast';
import {
  isTeammatesPlaced,
  loadNavLayout,
  saveNavLayout,
  type NavItem,
  type NavLayout,
} from '../lib/sidebarNavLayout';
import type { ViewPage } from '../features/tabs/tabStrip';
import { TeammatesIcon } from '../features/teammates/TeammatesIcon';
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
import { CountBadge } from './ui/Badge';
import { LazyBoundary } from './ui/LazyBoundary';
import { closeBotChat, useBotChatOpen } from './bots/botChatOpen';
import { named } from '../lib/lazyNamed';

const SidebarNavEditor = lazy(named(() => import('./SidebarNavEditor'), 'SidebarNavEditor'));
const TeammatesDot = lazy(
  named(() => import('../features/teammates/TeammatesDot'), 'TeammatesDot'),
);
const WorkingFace = lazy(named(() => import('../features/teammates/WorkingFace'), 'WorkingFace'));

// The names the editor lists; the outside-agent row names the agent waiting.
const NAV: Record<NavItem, { label: string; icon: IconComponent }> = {
  'pull-requests': { label: 'Pull requests', icon: GitPullRequest },
  automations: { label: 'Automations', icon: Automation },
  library: { label: 'Library', icon: Books },
  teammates: { label: 'Teammates', icon: TeammatesIcon },
  'outside-secrets': { label: 'Outside agents', icon: SquareTerminal },
};

// Pointing at a row warms its view's code. Module-level so the ref callbacks
// keep one identity and bind once per mount.
const LAZY_INTENT: Partial<Record<NavItem, (row: HTMLButtonElement | null) => () => void>> = {
  automations: (row) => bindLazySurfaceIntent('automations', row),
  library: (row) => bindLazySurfaceIntent('library', row),
  teammates: (row) => bindLazySurfaceIntent('teammates', row),
};

export function SidebarNavigation({ onNavigate }: { onNavigate?: () => void }) {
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
    shallowEqual,
  );
  const botOpen = useBotChatOpen();
  const [layout, setLayout] = useState(loadNavLayout);
  const [editing, setEditing] = useState(false);
  // Mounted from its first opening on, so closing it still animates.
  const [editorLoaded, setEditorLoaded] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);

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
    closeBotChat();
    onNavigate?.();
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
    teammates: (newTab) => {
      show({ kind: 'teammates' }, { type: 'OPEN_TEAMMATES' }, newTab);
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
  const trailing: Partial<Record<NavItem, ReactElement>> = {
    teammates: (
      <LazyBoundary key="teammates">
        <TeammatesDot
          onTeam={() => {
            if (isTeammatesPlaced()) return;
            changeLayout({
              ...layout,
              hidden: layout.hidden.filter((item) => item !== 'teammates'),
            });
          }}
        />
      </LazyBoundary>
    ),
    'outside-secrets': (
      <CountBadge key="outside-secrets" tone="new">
        {outside.waiting}
      </CountBadge>
    ),
  };
  const shown = layout.order.filter((item) => present(item) && !layout.hidden.includes(item));
  const tucked = layout.order.filter((item) => present(item) && layout.hidden.includes(item));

  const iconOf = (item: NavItem) => {
    if (item === 'teammates')
      return (
        <LazyBoundary error={<TeammatesIcon />} loading={<TeammatesIcon />}>
          <WorkingFace />
        </LazyBoundary>
      );
    const Icon = NAV[item].icon;
    return <Icon className="size-icon-md" />;
  };

  return (
    <div ref={rowsRef}>
      {shown.map((item) => {
        const active = !botOpen && state.mainView === item;
        return (
          <Row
            key={item}
            ref={LAZY_INTENT[item]}
            data-testid={`${item}-nav`}
            aria-current={active ? 'page' : undefined}
            icon={iconOf(item)}
            label={label(item)}
            trailing={trailing[item]}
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
        // What waits is not lost behind More.
        trailing={tucked.map((item) => trailing[item])}
        active={!botOpen && tucked.some((item) => state.mainView === item)}
        onClick={() => {
          if (editing) setEditing(false);
          else {
            setMoreOpen(!moreOpen);
            if (tucked.includes('teammates')) preloadLazySurface('teammates');
          }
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
            {trailing[item]}
          </Menu.Item>
        ))}
        {tucked.length > 0 && <Menu.Divider />}
        <Menu.Item
          icon={SlidersHorizontal}
          onSelect={() => {
            setEditorLoaded(true);
            setEditing(true);
          }}
        >
          Customize sidebar
        </Menu.Item>
      </Menu>
      {editorLoaded && (
        <LazyBoundary>
          <SidebarNavEditor
            open={editing}
            onClose={() => {
              setEditing(false);
            }}
            anchorRef={moreRef}
            // More moves as rows hide; the top of the rows does not.
            alignRef={rowsRef}
            layout={layout}
            items={NAV}
            onChange={changeLayout}
          />
        </LazyBoundary>
      )}
    </div>
  );
}

// A middle press would otherwise start the browser's autoscroll.
function preventAutoscroll(event: MouseEvent) {
  if (event.button === 1) event.preventDefault();
}

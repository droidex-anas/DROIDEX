import { useEffect, useRef, type MouseEvent } from 'react';
import { shallowEqual, useStoreDispatch, useStoreSelector, type Action } from '../hooks/useStore';
import { bindLazySurfaceIntent } from '../lib/chunkPreloader';
import { isEmbedded } from '../lib/embed';
import { opensInNewTab } from '../lib/shortcuts';
import type { ViewPage } from '../features/tabs/tabStrip';
import { resolvePrWorkspaceCwd } from '../features/pull-requests/lib/prWorkspaceCwd';
import { Automation, Books, GitPullRequest } from '@droidex/icons';
import { Row } from './ui/Row';
import { OutsideSecretsRow } from './secrets/OutsideSecrets';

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
  const automationsButtonRef = useRef<HTMLButtonElement>(null);
  const libraryButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => bindLazySurfaceIntent('automations', automationsButtonRef.current), []);
  useEffect(() => bindLazySurfaceIntent('library', libraryButtonRef.current), []);

  if (isEmbedded()) return null;

  // A primary-modifier or middle click gives the view its own tab, then shows
  // it there. Other auxiliary buttons (right click) do nothing.
  const navigate = (event: MouseEvent, page: ViewPage, navigation: Action) => {
    const newTab = opensInNewTab(event);
    if (event.button !== 0 && !newTab) return;
    if (newTab) dispatch({ type: 'OPEN_TAB', page });
    dispatch(navigation);
  };
  const openPullRequests = (event: MouseEvent) => {
    const cwd = resolvePrWorkspaceCwd({
      boundCwd: state.prWorkspaceCwd,
      activeCwd: state.activeSession?.cwd,
      workspaceKind: state.activeSession?.workspaceKind,
      workspaceCwds: state.workspaceCwds,
    });
    navigate(event, { kind: 'pull-requests' }, { type: 'OPEN_PULL_REQUESTS', cwd });
  };
  const openAutomations = (event: MouseEvent) => {
    navigate(event, { kind: 'automations' }, { type: 'OPEN_AUTOMATIONS' });
  };
  const openLibrary = (event: MouseEvent) => {
    navigate(event, { kind: 'library' }, { type: 'OPEN_LIBRARY' });
  };

  return (
    <>
      <Row
        data-testid="pull-requests-nav"
        icon={<GitPullRequest className="size-icon-md" />}
        label="Pull requests"
        active={state.mainView === 'pull-requests'}
        onClick={openPullRequests}
        onAuxClick={openPullRequests}
        onMouseDown={preventAutoscroll}
      />
      <Row
        ref={automationsButtonRef}
        data-testid="automations-nav"
        aria-current={state.mainView === 'automations' ? 'page' : undefined}
        icon={<Automation className="size-icon-md" />}
        label="Automations"
        active={state.mainView === 'automations'}
        onClick={openAutomations}
        onAuxClick={openAutomations}
        onMouseDown={preventAutoscroll}
      />
      <Row
        ref={libraryButtonRef}
        data-testid="library-nav"
        aria-current={state.mainView === 'library' ? 'page' : undefined}
        icon={<Books className="size-icon-md" />}
        label="Library"
        active={state.mainView === 'library'}
        onClick={openLibrary}
        onAuxClick={openLibrary}
        onMouseDown={preventAutoscroll}
      />
      <OutsideSecretsRow onMouseDown={preventAutoscroll} />
    </>
  );
}

// A middle press would otherwise start the browser's autoscroll.
function preventAutoscroll(event: MouseEvent) {
  if (event.button === 1) event.preventDefault();
}

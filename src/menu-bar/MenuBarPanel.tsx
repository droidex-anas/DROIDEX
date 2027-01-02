import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { animate } from 'framer-motion';
import { AlertTriangle } from '@droidex/icons';
import BotHost from '../components/bots/BotHost';
import { BotAvatar } from '../components/bots/BotAvatar';
import { BOT_CHAT, closeBotChat, openBotChat } from '../components/bots/botChatOpen';
import { useBotStatus } from '../components/bots/botStatus';
import type LoadedBotChat from '../components/bots/chat/BotChat';
import {
  closePanel,
  closeReading,
  openDialog,
  openPagesElsewhere,
  useBotUi,
} from '../components/bots/chat/botUi';
import { OpenedFilesHost } from '../components/files/OpenedFilesHost';
import { Button } from '../components/ui/Button';
import { EmptyState } from '../components/ui/EmptyState';
import { LazyBoundary } from '../components/ui/LazyBoundary';
import { useBot } from '../features/bot/bot';
import { ArtifactViewer } from '../features/library/ArtifactViewer';
import { useOpenedArtifact } from '../features/library/openedArtifact';
import { readProjects } from '../features/projects/client';
import { projectChatIds } from '../features/projects/projectActivity';
import { useDocumentVisible } from '../hooks/useDocumentVisible';
import { useStoreDispatch, type Action } from '../hooks/useStore';
import { useThemeSync } from '../hooks/useThemeSync';
import type { MenuBarApi, MenuBarPanelView } from '../lib/desktopContract';
import { TRANSITION } from '../lib/motion';
import { botPagePlace, settingsPlace, teammatePlace } from '../lib/windowPlaces';
import { GrabHandle } from './GrabHandle';
import { onThemeSavedElsewhere } from './savedTheme';
import { StoreActionTaker } from './StoreActionTaker';

/** Half-way between the panel's two heights, 340 and 720. */
const TALL_FROM_PX = 530;

/** The bot's chat in the panel under its menu bar icon. */
export function MenuBarPanel({ api }: { api: MenuBarApi }) {
  useRestWhileHidden();
  useMainWindowTheme();
  const takesToApp = useWayToApp(api);
  const [isHomeRead, setHomeRead] = useState(false);
  return (
    <StoreActionTaker takes={takesToApp}>
      <BotHost welcome={false} inPanel onHomeRead={setHomeRead} />
      <Shell api={api} isHomeRead={isHomeRead} />
    </StoreActionTaker>
  );
}

function Shell({ api, isHomeRead }: { api: MenuBarApi; isHomeRead: boolean }) {
  const { panel } = api;
  const view = usePanelView(panel);
  const isTall = useIsTall();
  const { loaded, met } = useBotStatus();
  const isVisible = useDocumentVisible();
  const hasFailed = useBot((state) => state.status === 'error');
  const content = useRef<HTMLDivElement>(null);
  const ready = useCallback(() => {
    const show = async () => {
      // The bot's face only draws once its pictures have loaded.
      const pictures = content.current?.querySelectorAll('image') ?? [];
      await Promise.allSettled([...pictures].map((picture) => picture.decode()));
      // A picture can reach the screen a frame after the page around it.
      for (let frame = 0; frame < 3; frame += 1) await new Promise(requestAnimationFrame);
      await panel.ready();
    };
    void show();
  }, [panel]);
  const isHandover = window.location.hash === '#handover';
  const needsChat = !isHandover || isVisible || view !== 'hidden';
  // Not a lazy component: React holds what follows a drawn fallback back for 300 ms.
  const [BotChat, setBotChat] = useState<typeof LoadedBotChat | null>(null);
  useEffect(() => {
    if (!needsChat) return;
    import('../components/bots/chat/BotChat').then(
      (chat) => {
        setBotChat(() => chat.default);
      },
      (error: unknown) => {
        // For the boundary around it, which then offers the app instead.
        setBotChat(() => () => {
          throw error;
        });
      },
    );
  }, [needsChat]);
  useEffect(() => {
    if (loaded && !met) ready();
  }, [loaded, met, ready]);
  const { panel: details } = useBotUi();

  // Its chat first opens when you, or its news, first need it: opening it starts its agent.
  const [wasShown, setWasShown] = useState(false);
  // A peek is about what just came, so it starts over at the end of the chat.
  const [peeks, setPeeks] = useState(0);
  useLayoutEffect(() => {
    if (view === 'open') openBotChat();
    else closeBotChat();
    if (view === 'hidden') return;
    setWasShown(true);
    if (view === 'peek') {
      closePanel();
      closeReading();
      openDialog(null);
      setPeeks((count) => count + 1);
    }
  }, [view]);

  const isShown = view !== 'hidden';
  useLayoutEffect(() => {
    if (isShown && content.current)
      void animate(content.current, { opacity: [0, 1] }, TRANSITION.open);
  }, [isShown]);

  const [hasFileOpen, setHasFileOpen] = useState(false);
  useRoomForMore(panel, hasFileOpen);

  useEffect(() => {
    const { documentElement } = document;
    const hold = () => {
      panel.hold(true);
    };
    const letGo = () => {
      panel.hold(false);
    };
    documentElement.addEventListener('pointerenter', hold);
    documentElement.addEventListener('pointerleave', letGo);
    // Whatever is open inside takes Escape first and stops it there.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing)
        void panel.close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      documentElement.removeEventListener('pointerenter', hold);
      documentElement.removeEventListener('pointerleave', letGo);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [panel]);

  const openApp = () => {
    void panel.openInApp(BOT_CHAT);
  };
  return (
    <main ref={content} className="menu-bar-panel flex h-full flex-col bg-bg text-primary">
      {loaded && !met ? (
        <MeetInApp onOpenApp={openApp} />
      ) : (
        wasShown &&
        (isHomeRead || hasFailed) &&
        BotChat && (
          <LazyBoundary
            error={
              <div className="flex min-h-0 flex-1 items-center justify-center px-6">
                <EmptyState
                  icon={AlertTriangle}
                  title="This didn’t open"
                  description="The chat is fine. Open it in DROIDEX."
                >
                  <Button onClick={openApp}>Open in DROIDEX</Button>
                </EmptyState>
              </div>
            }
          >
            <BotChat
              key={peeks}
              onReady={ready}
              onOpenApp={openApp}
              takesFocus={view === 'open' && !details.open}
            />
          </LazyBoundary>
        )
      )}
      <GrabHandle
        panel={panel}
        isTall={isTall}
        onSize={(botSize) => api.setPreference({ botSize })}
      />
      <ArtifactViewer />
      <OpenedFilesHost onOverPage={setHasFileOpen} />
    </main>
  );
}

/** The welcome needs the room of the app's window. */
function MeetInApp({ onOpenApp }: { onOpenApp: () => void }) {
  const { name, look } = useBotStatus();
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-6">
      <EmptyState
        illustration={<BotAvatar look={look} mood="idle" size={72} />}
        title={`Meet ${name}`}
        description="Say hello in DROIDEX first. After that, its chat drops down from here."
      >
        <Button variant="primary" onClick={onOpenApp}>
          Open DROIDEX
        </Button>
      </EmptyState>
    </div>
  );
}

/** The stylesheet rests every animation while nobody can see it. */
function useRestWhileHidden() {
  const isVisible = useDocumentVisible();
  useEffect(() => {
    const { documentElement } = document;
    if (isVisible) documentElement.removeAttribute('data-window-hidden');
    else documentElement.setAttribute('data-window-hidden', 'true');
  }, [isVisible]);
}

/** Looks like the main window, which alone sets the app's icon and how its windows are drawn. */
function useMainWindowTheme() {
  const dispatch = useStoreDispatch();
  useThemeSync(true);
  useEffect(
    () =>
      onThemeSavedElsewhere((theme, customThemes) => {
        for (const preset of customThemes) dispatch({ type: 'SAVE_CUSTOM_THEME', preset });
        dispatch({ type: 'SET_THEME', theme });
      }),
    [dispatch],
  );
}

/** Whatever would open here but needs the app's window opens there. */
function useWayToApp({ panel }: MenuBarApi): (action: Action) => boolean {
  const dispatch = useStoreDispatch();
  useEffect(() => {
    // No chat of the app's is behind this one, so a file opens over it and not beside another.
    dispatch({ type: 'CHATS_COVERED', covered: true, at: Date.now() });
    return openPagesElsewhere((chat) => {
      void panel.openInApp(botPagePlace(chat));
    });
  }, [dispatch, panel]);
  return useCallback(
    (action) => {
      const place = placeOf(action);
      if (place === null) return false;
      void panel.openInApp(place);
      return true;
    },
    [panel],
  );
}

function placeOf(action: Action): string | null {
  switch (action.type) {
    case 'SET_ACTIVE_SESSION':
      return action.id;
    case 'OPEN_PROJECT': {
      // The app opens a Project for any chat of its own.
      const project = readProjects().projects.find(({ id }) => id === action.projectId);
      return (project && projectChatIds(project).at(0)) ?? BOT_CHAT;
    }
    case 'OPEN_SETTINGS':
      return settingsPlace(action.request.tab);
    case 'OPEN_TEAMMATES':
      return action.teammateId ? teammatePlace(action.teammateId) : null;
    case 'OPEN_UTILITY_TOOL':
      return action.appSessionId ?? BOT_CHAT;
    default:
      return null;
  }
}

function usePanelView(panel: MenuBarApi['panel']): MenuBarPanelView {
  const [view, setView] = useState<MenuBarPanelView>('hidden');
  useEffect(() => {
    let hasNewer = false;
    const stop = panel.onView((next) => {
      hasNewer = true;
      setView(next);
    });
    panel.view().then(
      (current) => {
        if (!hasNewer) setView(current);
      },
      (error: unknown) => {
        console.error('[menu-bar] The panel’s view did not load', error);
      },
    );
    return () => {
      hasNewer = true;
      stop();
    };
  }, [panel]);
  return view;
}

function useIsTall(): boolean {
  return useSyncExternalStore(onResize, () => window.innerHeight >= TALL_FROM_PX);
}

function onResize(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => {
    window.removeEventListener('resize', listener);
  };
}

/** Details and anything opened to read stand in the full height, and give it back after. */
function useRoomForMore(panel: MenuBarApi['panel'], hasFileOpen: boolean) {
  const { panel: details, dialog, reading } = useBotUi();
  const artifact = useOpenedArtifact();
  const needsRoom =
    details.open || dialog !== null || reading !== null || artifact !== null || hasFileOpen;
  useEffect(() => {
    panel.makeRoom(needsRoom);
  }, [panel, needsRoom]);
}

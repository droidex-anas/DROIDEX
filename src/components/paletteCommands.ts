import { useMemo, type ComponentType } from 'react';
import {
  Download,
  FileText,
  GitPullRequest,
  Phone,
  Settings,
  SquarePen,
  SquareTerminal,
} from '@droidex/icons';
import { resolvePrWorkspaceCwd } from '../features/pull-requests/lib/prWorkspaceCwd';
import { activeProduct } from '../features/tabs/tabStrip';
import { useTeammates } from '../features/teammates/client';
import { faceIcon } from '../features/teammates/TeammateFace';
import { TeammatesIcon } from '../features/teammates/TeammatesIcon';
import { useStoreApi, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { isEmbedded } from '../lib/embed';
import { simulatorApi } from '../lib/simulator';
import { formatChord } from '../lib/shortcuts';
import type { UtilityTool } from '../lib/utilityPanel';

export interface PaletteCommand {
  /** Tells apart commands whose labels can be the same. */
  id?: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  shortcut?: string;
  keywords?: string;
  run: () => void;
}

export function usePaletteCommands(onOpenTool: (tool: UtilityTool) => void): PaletteCommand[] {
  const dispatch = useStoreDispatch();
  const store = useStoreApi();
  const chatShown = useStoreSelector(
    (current) => current.activeAppSessionId !== null && current.mainView === 'session',
  );
  const shortcutBindings = useStoreSelector((current) => current.shortcutBindings);
  const teammates = useTeammates((all) => all.teammates);
  const { phone } = useViewportLayout();

  return useMemo(() => {
    // An embedded app has no tabs, and a terminal or a doc opens beside a chat. A phone
    // shows one tab and has no terminal.
    const commands: PaletteCommand[] = [];
    if (!isEmbedded() && !phone) {
      commands.push({
        label: 'New Tab',
        icon: SquarePen,
        shortcut: formatChord(shortcutBindings.newTab),
        run: () => {
          dispatch({ type: 'OPEN_NEW_TAB', product: activeProduct(store.getState()) });
        },
      });
    }
    if (chatShown && !phone) {
      commands.push({
        label: 'New Terminal',
        icon: SquareTerminal,
        shortcut: formatChord('Ctrl+`'),
        run: () => {
          onOpenTool('terminal');
        },
      });
    }
    if (chatShown && !phone && simulatorApi()) {
      commands.push({
        label: 'iOS Simulator',
        icon: Phone,
        keywords: 'iphone ipad xcode',
        run: () => {
          onOpenTool('simulator');
        },
      });
    }
    if (chatShown) {
      commands.push({
        label: 'New Doc',
        icon: FileText,
        run: () => {
          onOpenTool('document');
        },
      });
    }
    commands.push(
      {
        label: 'Import Session',
        icon: Download,
        keywords:
          'claude code codex opencode droid copilot grok antigravity cli history transcript',
        run: () => {
          dispatch({ type: 'OPEN_IMPORT_SESSION' });
        },
      },
      {
        label: 'Pull Requests',
        icon: GitPullRequest,
        run: () => {
          const state = store.getState();
          const session = state.activeAppSessionId
            ? state.sessions[state.activeAppSessionId]
            : null;
          const cwd = resolvePrWorkspaceCwd({
            boundCwd: state.prWorkspaceCwd,
            activeCwd: session?.cwd,
            workspaceKind: session?.workspaceKind,
            workspaceCwds: state.workspaceCwds,
          });
          dispatch({ type: 'OPEN_PULL_REQUESTS', cwd });
        },
      },
      {
        label: 'Teammates',
        icon: TeammatesIcon,
        keywords: 'agents team',
        run: () => {
          dispatch({ type: 'OPEN_TEAMMATES' });
        },
      },
      ...teammates.map(({ id, name, look, about }) => ({
        id: `teammate:${id}`,
        label: name,
        icon: faceIcon(look),
        keywords: `teammate ${about}`.toLowerCase(),
        run: () => {
          dispatch({ type: 'OPEN_TEAMMATES', teammateId: id });
        },
      })),
      {
        label: 'Settings',
        icon: Settings,
        shortcut: formatChord(shortcutBindings.openSettings),
        run: () => {
          dispatch({ type: 'TOGGLE_SETTINGS' });
        },
      },
    );
    return commands;
  }, [dispatch, store, chatShown, shortcutBindings, teammates, onOpenTool, phone]);
}

// Shorter than this, a query is as likely the start of a chat's title.
const NAMED_MIN_QUERY = 3;

/** The commands a query finds. `named` when it is the start of one's name. */
export function matchCommands(
  commands: PaletteCommand[],
  query: string,
): { found: PaletteCommand[]; named: boolean } {
  const needle = query.toLowerCase();
  const found = commands.filter(
    ({ label, keywords }) =>
      label.toLowerCase().includes(needle) || (keywords?.includes(needle) ?? false),
  );
  const named =
    needle.length >= NAMED_MIN_QUERY &&
    found.some(({ label }) => label.toLowerCase().startsWith(needle));
  return { found, named };
}

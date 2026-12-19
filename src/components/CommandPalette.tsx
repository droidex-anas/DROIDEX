import { useState, type ComponentType } from 'react';
import {
  ArrowRight,
  Download,
  GitPullRequest,
  Settings,
  SquarePen,
  SquareTerminal,
} from '@droidex/icons';
import { shallowEqual, useStoreApi, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { resolvePrWorkspaceCwd } from '../features/pull-requests/lib/prWorkspaceCwd';
import { activeProduct } from '../features/tabs/tabStrip';
import { isEmbedded } from '../lib/embed';
import { formatChord } from '../lib/shortcuts';
import type { UtilityTool } from '../lib/utilityPanel';
import PaletteShell from './PaletteShell';
import { Kbd } from './ui/Kbd';
import { usePaletteNavigation } from './usePaletteNavigation';

interface Command {
  id: 'new-tab' | 'import-session' | 'new-terminal' | 'pull-requests' | 'settings';
  label: string;
  icon: ComponentType<{ className?: string }>;
  shortcut?: string;
  keywords?: string;
}

interface CommandPaletteProps {
  onOpenTool: (tool: UtilityTool) => void;
}

export default function CommandPalette({ onOpenTool }: CommandPaletteProps) {
  const dispatch = useStoreDispatch();
  const prWorkspace = useStoreSelector((current) => {
    const activeSession = current.activeAppSessionId
      ? current.sessions[current.activeAppSessionId]
      : null;
    return {
      boundCwd: current.prWorkspaceCwd,
      activeCwd: activeSession?.cwd,
      workspaceKind: activeSession?.workspaceKind,
      workspaceCwds: current.workspaceCwds,
    };
  }, shallowEqual);
  const hasActiveSession = useStoreSelector((current) => current.activeAppSessionId !== null);
  const shortcutBindings = useStoreSelector((current) => current.shortcutBindings);
  const store = useStoreApi();
  const [query, setQuery] = useState('');

  // An embedded app has no tabs, and a terminal needs a session.
  const commands: Command[] = [];
  if (!isEmbedded()) {
    commands.push({
      id: 'new-tab',
      label: 'New Tab',
      icon: SquarePen,
      shortcut: formatChord(shortcutBindings.newTab),
    });
  }
  if (hasActiveSession) {
    commands.push({
      id: 'new-terminal',
      label: 'New Terminal',
      icon: SquareTerminal,
      shortcut: formatChord('Ctrl+`'),
    });
  }
  commands.push(
    {
      id: 'import-session',
      label: 'Import Session',
      icon: Download,
      keywords: 'claude code codex opencode droid cli history transcript',
    },
    { id: 'pull-requests', label: 'Pull Requests', icon: GitPullRequest },
    {
      id: 'settings',
      label: 'Settings',
      icon: Settings,
      shortcut: formatChord(shortcutBindings.openSettings),
    },
  );

  const close = () => {
    dispatch({ type: 'CLOSE_COMMAND_PALETTE' });
  };

  const queryLower = query.toLowerCase();
  const filtered = commands.filter(
    (c) =>
      c.label.toLowerCase().includes(queryLower) ||
      c.id.includes(queryLower) ||
      (c.keywords?.includes(queryLower) ?? false),
  );

  const commandActions: Record<Command['id'], () => void> = {
    'new-tab': () => {
      dispatch({ type: 'OPEN_NEW_TAB', product: activeProduct(store.getState()) });
    },
    'import-session': () => {
      dispatch({ type: 'OPEN_IMPORT_SESSION' });
    },
    'new-terminal': () => {
      onOpenTool('terminal');
    },
    'pull-requests': () => {
      dispatch({ type: 'OPEN_PULL_REQUESTS', cwd: resolvePrWorkspaceCwd(prWorkspace) });
    },
    settings: () => {
      dispatch({ type: 'TOGGLE_SETTINGS' });
    },
  };

  const runCommand = (cmd: Command) => {
    dispatch({ type: 'CLOSE_COMMAND_PALETTE' });
    commandActions[cmd.id]();
  };

  const { selected, selectedRowRef, setSelected, handleKeyDown, handleWheel } =
    usePaletteNavigation(query, filtered, runCommand, close);

  return (
    <PaletteShell
      onClose={close}
      query={query}
      onQueryChange={setQuery}
      onKeyDown={handleKeyDown}
      onResultsWheel={handleWheel}
      placeholder="Type a command or search..."
      inputAriaLabel="Command palette"
      enterHint="Select"
    >
      {filtered.length === 0 && (
        <div className="px-4 py-8 text-center text-body-lg text-muted">No commands found</div>
      )}
      {filtered.map((cmd, i) => {
        const Icon = cmd.icon;
        return (
          <button
            key={cmd.id}
            ref={i === selected ? selectedRowRef : undefined}
            onMouseMove={() => {
              setSelected(i);
            }}
            onClick={() => {
              runCommand(cmd);
            }}
            className={`w-full flex items-center gap-3 rounded-md px-2.5 py-2.5 text-left transition-colors ${
              i === selected ? 'bg-elevated dark:bg-active' : ''
            }`}
          >
            <span className="flex size-icon-md shrink-0 items-center justify-center text-muted">
              <Icon className="size-icon-md" />
            </span>
            <span className="flex-1 text-body text-primary">{cmd.label}</span>
            {cmd.shortcut && <Kbd>{cmd.shortcut}</Kbd>}
            {i === selected && <ArrowRight className="size-icon-sm text-accent" />}
          </button>
        );
      })}
    </PaletteShell>
  );
}

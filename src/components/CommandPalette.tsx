import { useState, type ComponentType } from 'react';
import { ArrowRight, Settings, SquarePen, SquareTerminal, GitPullRequest } from '@droidex/icons';
import { shallowEqual, useStoreApi, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { resolvePrWorkspaceCwd } from '../features/pull-requests/lib/prWorkspaceCwd';
import { activeProduct } from '../features/tabs/tabStrip';
import { isEmbedded } from '../lib/embed';
import { formatChord } from '../lib/shortcuts';
import type { UtilityTool } from '../lib/utilityPanel';
import PaletteShell from './PaletteShell';
import { Kbd } from './ui/Kbd';
import { usePaletteNavigation } from './usePaletteNavigation';
import { useViewportLayout } from '../hooks/useViewportLayout';

interface Command {
  id: 'new-tab' | 'new-terminal' | 'pull-requests' | 'settings';
  label: string;
  icon: ComponentType<{ className?: string }>;
  shortcut?: string;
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
  // A touch device has no keyboard to press the shortcuts with.
  const { touch, phone } = useViewportLayout();

  // An embedded app has no tabs, and a terminal needs a session. A phone
  // shows one tab and has no terminal.
  const commands: Command[] = [];
  if (!isEmbedded() && !phone) {
    commands.push({
      id: 'new-tab',
      label: 'New Tab',
      icon: SquarePen,
      shortcut: formatChord(shortcutBindings.newTab),
    });
  }
  if (hasActiveSession && !phone) {
    commands.push({
      id: 'new-terminal',
      label: 'New Terminal',
      icon: SquareTerminal,
      shortcut: formatChord('Ctrl+`'),
    });
  }
  commands.push(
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

  const filtered = commands.filter(
    (c) =>
      c.label.toLowerCase().includes(query.toLowerCase()) || c.id.includes(query.toLowerCase()),
  );

  const commandActions: Record<Command['id'], () => void> = {
    'new-tab': () => {
      dispatch({ type: 'OPEN_NEW_TAB', product: activeProduct(store.getState()) });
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
            {cmd.shortcut && !touch && <Kbd>{cmd.shortcut}</Kbd>}
            {i === selected && <ArrowRight className="size-icon-sm text-accent" />}
          </button>
        );
      })}
    </PaletteShell>
  );
}

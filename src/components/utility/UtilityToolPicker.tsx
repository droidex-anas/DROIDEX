import type { RefObject } from 'react';
import type { UtilityTool } from '../../lib/utilityPanel';
import { preloadLazySurface } from '../../lib/chunkPreloader';
import type { LazySurface } from '../../lib/lazySurfaces';
import { Menu } from '../ui/Menu';
import { Row } from '../ui/Row';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { utilityToolOption } from './utilityToolOptions';

const TOOL_SURFACES: Record<UtilityTool, LazySurface> = {
  review: 'review',
  browser: 'browser',
  terminal: 'terminal',
  files: 'files',
  canvas: 'canvas',
  agents: 'agents',
  background: 'background',
  side: 'sideChats',
  'pull-request': 'pullRequestPane',
  document: 'document',
  file: 'file',
};

function preloadHandlers(tool: UtilityTool) {
  const preload = () => {
    preloadLazySurface(TOOL_SURFACES[tool]);
  };
  return { onPointerEnter: preload, onFocus: preload };
}

// What an empty pane opens with: its tools as large plain tiles.
export function UtilityToolGrid({
  tools,
  onSelect,
}: {
  tools: UtilityTool[];
  onSelect: (tool: UtilityTool) => void;
}) {
  return (
    <div role="menu" aria-label="Utility tools" className="grid w-full grid-cols-2 gap-2">
      {tools.map((tool) => {
        const option = utilityToolOption(tool);
        const Icon = option.icon;
        return (
          <button
            key={tool}
            type="button"
            role="menuitem"
            {...preloadHandlers(tool)}
            onClick={() => {
              onSelect(tool);
            }}
            className="group flex select-none flex-col items-start gap-6 rounded-lg bg-elevated/50 p-4 text-body text-secondary transition-colors hover:bg-elevated hover:text-primary"
          >
            {Icon && (
              <Icon className="size-icon-md text-muted transition-colors group-hover:text-primary" />
            )}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

// On a phone the empty tools sheet lists the tools as rows with a line each,
// top-aligned, so the sheet is only as tall as the list.
export function UtilityToolList({
  tools,
  onSelect,
}: {
  tools: UtilityTool[];
  onSelect: (tool: UtilityTool) => void;
}) {
  return (
    <div role="menu" aria-label="Utility tools" className="flex flex-col px-2 pb-3">
      {tools.map((tool) => {
        const option = utilityToolOption(tool);
        const Icon = option.icon;
        return (
          <Row
            key={tool}
            role="menuitem"
            icon={Icon ? <Icon className="size-icon-md" /> : null}
            label={
              <>
                <span className="block truncate">{option.label}</span>
                {option.description && (
                  <span className="block truncate text-caption text-muted">
                    {option.description}
                  </span>
                )}
              </>
            }
            {...preloadHandlers(tool)}
            onClick={() => {
              onSelect(tool);
            }}
          />
        );
      })}
    </div>
  );
}

// The header's add menu: the tools as a compact list with their shortcuts.
export function UtilityToolMenu({
  open,
  onClose,
  anchorRef,
  tools,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  tools: UtilityTool[];
  onSelect: (tool: UtilityTool) => void;
}) {
  // A touch device has no keyboard to press the chords with.
  const { touch } = useViewportLayout();
  return (
    <Menu open={open} onClose={onClose} anchorRef={anchorRef} label="Open utility tool">
      {tools.map((tool) => {
        const option = utilityToolOption(tool);
        return (
          <Menu.Item
            key={tool}
            icon={option.icon}
            {...preloadHandlers(tool)}
            onSelect={() => {
              onSelect(tool);
            }}
          >
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            {option.shortcut && !touch && <Menu.Shortcut>{option.shortcut}</Menu.Shortcut>}
          </Menu.Item>
        );
      })}
    </Menu>
  );
}

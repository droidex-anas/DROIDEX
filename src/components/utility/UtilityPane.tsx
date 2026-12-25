import { Fragment, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { PanelRight, Plus } from '@droidex/icons';
import { Button } from '../ui/Button';
import { LazyBoundary } from '../ui/LazyBoundary';
import { Tooltip } from '../ui/Tooltip';
import type { UtilityPanelState, UtilityTab, UtilityTool } from '../../lib/utilityPanel';
import { useStoreSelector } from '../../hooks/useStore';
import { mainRowLeadPx, revealActiveTab, scrollTabsSideways } from '../../features/tabs/tabStrip';
import { PaneResizeHandle } from './PaneResizeHandle';
import { UtilityToolGrid, UtilityToolMenu } from './UtilityToolPicker';
import { UtilityTabChip } from './UtilityTabChip';
import { UTILITY_TOOL_OPTIONS } from './utilityToolOptions';

const LazyUtilityHome = lazy(async () => ({
  default: (await import('./UtilityHome')).UtilityHome,
}));

export function UtilityPane({
  panel,
  width,
  minWidth,
  maxWidth,
  onResize,
  onResizeEnd,
  onOpenTool,
  onActivateTab,
  onCloseTab,
  onClosePane,
  renderTab,
  expanded = false,
  header,
}: {
  panel: UtilityPanelState;
  width: number;
  minWidth: number;
  maxWidth: number;
  onResize: (width: number) => void;
  onResizeEnd: (width: number) => void;
  onOpenTool: (tool: UtilityTool) => void;
  onActivateTab: (tabId: string) => void;
  onCloseTab: (tab: UtilityTab) => void;
  onClosePane: () => void;
  renderTab: (tab: UtilityTab) => ReactNode;
  expanded?: boolean;
  /**
   * A tool that owns the window's top row itself, in place of the tab strip:
   * the expanded Canvas board names the canvas there (spec §4). Hiding the pane
   * stays beside it.
   */
  header?: ReactNode;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const addRef = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tabsRef.current) revealActiveTab(tabsRef.current, 'smooth');
  }, [panel.activeTabId]);
  // Expanded, the pane owns the view's top row, where the traffic lights and
  // the sidebar toggle may sit too. A tool with its own header keeps the chat
  // column to its left, which holds them.
  const rowLeadPx = useStoreSelector(mainRowLeadPx);
  const leadPx = expanded && !header && rowLeadPx !== null ? rowLeadPx : undefined;
  const activeTab = panel.tabs.find((tab) => tab.id === panel.activeTabId) ?? null;
  const openSingletons = new Set(panel.tabs.map((tab) => tab.tool));
  const availableTools = UTILITY_TOOL_OPTIONS.map((option) => option.tool).filter(
    (tool) => tool === 'terminal' || !openSingletons.has(tool),
  );

  return (
    <aside
      aria-label="Utility pane"
      className="relative isolate flex h-full w-full min-w-0 flex-col overflow-hidden bg-sidebar"
    >
      {!expanded && (
        <PaneResizeHandle
          label="Resize utility pane"
          width={width}
          min={minWidth}
          max={maxWidth}
          onResize={onResize}
          onResizeEnd={onResizeEnd}
        />
      )}

      <header
        data-electron-drag-region
        className="window-strip flex items-center gap-1 px-2"
        style={leadPx === undefined ? undefined : { paddingLeft: leadPx }}
      >
        {header ?? (
          <>
            <div
              ref={tabsRef}
              role="tablist"
              aria-label="Open utility tools"
              onWheel={scrollTabsSideways}
              className="no-scrollbar scroll-fade-x flex min-w-0 items-center gap-1 overflow-x-auto"
            >
              {panel.tabs.map((tab) => (
                <UtilityTabChip
                  key={tab.id}
                  tab={tab}
                  active={tab.id === panel.activeTabId}
                  onActivate={() => {
                    onActivateTab(tab.id);
                  }}
                  onClose={() => {
                    onCloseTab(tab);
                  }}
                />
              ))}
            </div>

            <Tooltip label="Open another tool" placement="bottom">
              <Button
                ref={addRef}
                variant="ghost"
                size="md"
                icon={Plus}
                aria-label="Open another tool"
                aria-expanded={menuOpen}
                onClick={() => {
                  setMenuOpen((open) => !open);
                }}
              />
            </Tooltip>
            <div className="min-w-0 flex-1" />
          </>
        )}
        <Tooltip label="Hide utility pane" placement="bottom">
          <Button
            variant="ghost"
            size="md"
            icon={PanelRight}
            aria-label="Hide utility pane"
            onClick={onClosePane}
          />
        </Tooltip>
      </header>

      <UtilityToolMenu
        open={menuOpen}
        onClose={() => {
          setMenuOpen(false);
        }}
        anchorRef={addRef}
        tools={availableTools}
        onSelect={onOpenTool}
      />

      <div role="tabpanel" className="min-h-0 flex-1 overflow-hidden">
        {activeTab ? (
          <Fragment key={activeTab.id}>{renderTab(activeTab)}</Fragment>
        ) : (
          <LazyBoundary
            error={
              <div className="p-4">
                <UtilityToolGrid tools={availableTools} onSelect={onOpenTool} />
              </div>
            }
          >
            <LazyUtilityHome tools={availableTools} onOpenTool={onOpenTool} />
          </LazyBoundary>
        )}
      </div>
    </aside>
  );
}

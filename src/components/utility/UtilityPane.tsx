import { Fragment, lazy, useEffect, useRef, useState, type ReactNode } from 'react';
import { PanelRight, Plus, X } from '@droidex/icons';
import { Button } from '../ui/Button';
import { LazyBoundary } from '../ui/LazyBoundary';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../ui/cn';
import type { UtilityPanelState, UtilityTab, UtilityTool } from '../../lib/utilityPanel';
import { useStoreSelector } from '../../hooks/useStore';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { isRemoteClient } from '../../lib/desktop';
import { useIosProject } from '../../lib/simulator';
import { mainRowLeadPx, revealActiveTab, scrollTabsSideways } from '../../features/tabs/tabStrip';
import { PaneResizeHandle } from './PaneResizeHandle';
import { UtilityToolGrid, UtilityToolList, UtilityToolMenu } from './UtilityToolPicker';
import { UtilityTabChip } from './UtilityTabChip';
import { pickerTools, toolAvailable } from './utilityToolOptions';

const LazyUtilityHome = lazy(async () => ({
  default: (await import('./UtilityHome')).UtilityHome,
}));

export function UtilityPane({
  panel,
  cwd,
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
  /** The chat's folder, which decides whether the simulator is offered. */
  cwd: string;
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
  // On a phone the pane is the body of a tools sheet: nothing resizes, and it
  // closes from its own × as well as the sheet's handle.
  const { phone } = useViewportLayout();
  const host = { phone, remote: isRemoteClient() };
  const addRef = useRef<HTMLButtonElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tabsRef.current) revealActiveTab(tabsRef.current, 'smooth');
  }, [panel.activeTabId]);
  // Expanded, the pane owns the view's top row, where the traffic lights and
  // the sidebar toggle may sit too. A tool with its own header keeps the chat
  // column to its left, which holds them.
  const rowLeadPx = useStoreSelector(mainRowLeadPx);
  const leadPx = !phone && expanded && !header && rowLeadPx !== null ? rowLeadPx : undefined;
  // A terminal or Canvas tab the store holds stays put for the desktop and is
  // simply not shown on a phone; the next tab that can show takes its place.
  const tabs = panel.tabs.filter((tab) => toolAvailable(tab.tool, host));
  const activeTab = tabs.find((tab) => tab.id === panel.activeTabId) ?? tabs.at(0) ?? null;
  const openSingletons = new Set(panel.tabs.map((tab) => tab.tool));
  const hasIosProject = useIosProject(panel.open ? cwd : undefined);
  const offeredTools = pickerTools(host, hasIosProject);
  const availableTools = offeredTools.filter(
    (tool) => tool === 'terminal' || tool === 'document' || !openSingletons.has(tool),
  );
  // An empty phone sheet is the tool list itself: a title instead of tabs,
  // and no add button offering the same tools again.
  const phoneToolList = phone && tabs.length === 0;
  const toolGrid = <UtilityToolGrid tools={availableTools} onSelect={onOpenTool} />;
  let body: ReactNode;
  if (activeTab) body = <Fragment key={activeTab.id}>{renderTab(activeTab)}</Fragment>;
  else if (phone) body = <UtilityToolList tools={offeredTools} onSelect={onOpenTool} />;
  else
    body = (
      <LazyBoundary error={<div className="p-4">{toolGrid}</div>}>
        <LazyUtilityHome tools={availableTools} onOpenTool={onOpenTool} />
      </LazyBoundary>
    );

  return (
    <aside
      aria-label="Utility pane"
      className={cn(
        'relative flex h-full w-full min-w-0 flex-col overflow-hidden',
        !phone && 'bg-sidebar',
      )}
    >
      {!expanded && !phone && (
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
        data-electron-drag-region={phone ? undefined : true}
        className={cn(
          'flex items-center gap-1',
          phone ? 'h-11 shrink-0 px-3' : 'window-strip px-2',
        )}
        style={leadPx === undefined ? undefined : { paddingLeft: leadPx }}
      >
        {phoneToolList ? (
          <h2 className="min-w-0 flex-1 truncate px-2 text-heading text-primary">Tools</h2>
        ) : (
          (header ?? (
            <>
              <div
                ref={tabsRef}
                role="tablist"
                aria-label="Open utility tools"
                onWheel={scrollTabsSideways}
                className="no-scrollbar scroll-fade-x flex min-w-0 items-center gap-1 overflow-x-auto phone:-my-2 phone:gap-2 phone:py-2"
              >
                {tabs.map((tab) => (
                  <UtilityTabChip
                    key={tab.id}
                    tab={tab}
                    active={tab.id === activeTab?.id}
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
                  className="touch-target"
                  onClick={() => {
                    setMenuOpen((open) => !open);
                  }}
                />
              </Tooltip>
              <div className="min-w-0 flex-1" />
            </>
          ))
        )}
        {phone ? (
          <Button
            variant="ghost"
            size="md"
            icon={X}
            aria-label="Close tools"
            onClick={onClosePane}
            className="touch-target"
          />
        ) : (
          <Tooltip label="Hide utility pane" placement="bottom">
            <Button
              variant="ghost"
              size="md"
              icon={PanelRight}
              aria-label="Hide utility pane"
              onClick={onClosePane}
            />
          </Tooltip>
        )}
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
        {body}
      </div>
    </aside>
  );
}

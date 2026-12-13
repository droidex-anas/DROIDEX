import { Fragment, useRef, useState, type ReactNode } from 'react';
import { PanelRight, Plus, X } from '@droidex/icons';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import type { UtilityPanelState, UtilityTab, UtilityTool } from '../../lib/utilityPanel';
import { useStoreSelector } from '../../hooks/useStore';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { isRemoteClient } from '../../lib/desktop';
import { viewRowLeadPx } from '../../features/tabs/tabStrip';
import { PaneResizeHandle } from './PaneResizeHandle';
import { UtilityToolGrid, UtilityToolList, UtilityToolMenu } from './UtilityToolPicker';
import { pickerTools, toolAvailable, utilityToolOption } from './utilityToolOptions';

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
  // On a phone the pane is the body of a tools sheet: nothing resizes, and it
  // closes from its own × as well as the sheet's handle.
  const { phone } = useViewportLayout();
  const host = { phone, remote: isRemoteClient() };
  const addRef = useRef<HTMLButtonElement>(null);
  // Expanded, the pane owns the view's top row, where the traffic lights and
  // the sidebar toggle may sit too.
  const rowLeadPx = useStoreSelector(viewRowLeadPx);
  const leadPx = !phone && expanded && rowLeadPx !== null ? rowLeadPx : undefined;
  // A terminal or Canvas tab the store holds stays put for the desktop and is
  // simply not shown on a phone; the next tab that can show takes its place.
  const tabs = panel.tabs.filter((tab) => toolAvailable(tab.tool, host));
  const activeTab = tabs.find((tab) => tab.id === panel.activeTabId) ?? tabs.at(0) ?? null;
  const openSingletons = new Set(panel.tabs.map((tab) => tab.tool));
  const offeredTools = pickerTools(host);
  const availableTools = offeredTools.filter(
    (tool) => tool === 'terminal' || !openSingletons.has(tool),
  );
  // An empty phone sheet is the tool list itself: a title instead of tabs,
  // and no add button offering the same tools again.
  const phoneToolList = phone && tabs.length === 0;
  let body: ReactNode;
  if (activeTab) body = <Fragment key={activeTab.id}>{renderTab(activeTab)}</Fragment>;
  else if (phone) body = <UtilityToolList tools={offeredTools} onSelect={onOpenTool} />;
  else
    body = (
      <div className="flex h-full items-center justify-center px-3 pb-16">
        <div className="w-full max-w-xs">
          <UtilityToolGrid tools={offeredTools} onSelect={onOpenTool} />
        </div>
      </div>
    );

  return (
    <aside
      aria-label="Utility pane"
      className={`flex h-full w-full min-w-0 flex-col overflow-hidden ${phone ? '' : 'sidebar-frost'}`}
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
        className="flex h-9 shrink-0 items-center gap-1 pl-2 pr-1.5 phone:px-3"
        style={leadPx === undefined ? undefined : { paddingLeft: leadPx }}
      >
        {phoneToolList ? (
          <h2 className="min-w-0 flex-1 truncate px-2 text-heading text-primary">Tools</h2>
        ) : (
          (header ?? (
            <>
              {/* Padded on a phone so the tabs' touch targets fit inside the scroller's clip. */}
              <div
                role="tablist"
                aria-label="Open utility tools"
                className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto phone:-my-2 phone:gap-2 phone:py-2"
              >
                {tabs.map((tab) => {
                  const Icon = utilityToolOption(tab.tool).icon;
                  const active = tab.id === activeTab?.id;
                  return (
                    <div
                      key={tab.id}
                      className={`group flex h-control-sm max-w-44 shrink-0 select-none items-center gap-1.5 rounded-md px-2 text-label transition-colors ${
                        active
                          ? 'bg-active text-primary'
                          : 'text-muted hover:bg-elevated hover:text-primary'
                      }`}
                    >
                      <button
                        role="tab"
                        aria-selected={active}
                        title={tab.label}
                        onClick={() => {
                          onActivateTab(tab.id);
                        }}
                        className="touch-target flex min-w-0 flex-1 items-center gap-1.5 rounded-sm"
                      >
                        {Icon && <Icon className="size-icon-sm shrink-0" />}
                        <span className="truncate">{tab.label}</span>
                      </button>
                      <Tooltip label={`Close ${tab.label}`} placement="bottom">
                        <button
                          type="button"
                          aria-label={`Close ${tab.label}`}
                          className="touch-target ml-0.5 rounded-sm p-1 text-muted transition hover:bg-active hover:text-primary focus-visible:opacity-100 group-hover:opacity-100 can-hover:opacity-50"
                          onClick={(event) => {
                            event.stopPropagation();
                            onCloseTab(tab);
                          }}
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </Tooltip>
                    </div>
                  );
                })}
              </div>

              {/* A phone's two tools can both be open already, leaving nothing to add. */}
              {availableTools.length > 0 && (
                <Tooltip label="Open another tool" placement="bottom">
                  <Button
                    ref={addRef}
                    variant="ghost"
                    size="sm"
                    icon={Plus}
                    aria-label="Open another tool"
                    aria-expanded={menuOpen}
                    className="touch-target"
                    onClick={() => {
                      setMenuOpen((open) => !open);
                    }}
                  />
                </Tooltip>
              )}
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
            className="relative before:absolute before:-inset-1.5"
          />
        ) : (
          <Tooltip label="Hide utility pane" placement="bottom">
            <Button
              variant="ghost"
              size="sm"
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

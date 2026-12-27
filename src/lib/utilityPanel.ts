import { isRecord } from '@droidex/protocol';
import type { OpenedFiles } from './openedFiles';

export type UtilityTool =
  | 'review'
  | 'terminal'
  | 'browser'
  | 'simulator'
  | 'files'
  | 'canvas'
  | 'agents'
  | 'background'
  | 'side'
  | 'pull-request'
  | 'document'
  | 'file';

export interface FileLine {
  // Counted from 1.
  line: number;
}

export interface UtilityTab {
  id: string;
  tool: UtilityTool;
  label: string;
  terminalId?: string;
  cwd?: string;
  filePath?: string;
  // The line the Files pane was asked to show. Each ask is a new object, so
  // asking for the same line again scrolls back to it.
  fileLine?: FileLine | null;
  // The pull-request pane: the number it shows in the tab's cwd repository.
  prNumber?: number;
  // The document pane: the Library doc it shows.
  artifactId?: string;
  // The file pane: the file or pictures last opened from the chat.
  opened?: OpenedFiles;
  // The agents pane: the agent it is showing, absent or null while it shows the list.
  agentId?: string | null;
  // A named Canvas Open views this canvas without changing the chat attachment.
  canvasId?: string | null;
  // The frame an Open asked it to focus; null clears an earlier request.
  frameId?: string | null;
  // The design system document shown in place of the board; null shows the board.
  designSystemId?: string | null;
  // The document's version; null shows the latest.
  designSystemVersion?: number | null;
}

// The ids that point a singleton pane at one thing. Opening the tool again with
// a different one re-points the pane that is already open.
const TARGET_KEYS = [
  'filePath',
  'fileLine',
  'opened',
  'agentId',
  'canvasId',
  'frameId',
  'designSystemId',
  'designSystemVersion',
] as const;
type TargetKey = (typeof TARGET_KEYS)[number];

export interface UtilityPanelState {
  open: boolean;
  tabs: UtilityTab[];
  activeTabId: string | null;
}

const CLOSED_UTILITY_PANEL: UtilityPanelState = {
  open: false,
  tabs: [],
  activeTabId: null,
};

const SINGLETON_TOOLS = new Set<UtilityTool>([
  'review',
  'browser',
  'simulator',
  'files',
  'canvas',
  'agents',
  'background',
  'side',
  'file',
]);

// The tools whose pane can take the whole content row.
export function isExpandableTool(tool: UtilityTool | undefined): boolean {
  return (
    tool === 'browser' ||
    tool === 'canvas' ||
    tool === 'agents' ||
    tool === 'side' ||
    tool === 'document' ||
    tool === 'file'
  );
}

export function utilityPanelForSession(
  panels: Record<string, UtilityPanelState>,
  appSessionId: string | null | undefined,
): UtilityPanelState {
  if (!appSessionId) return CLOSED_UTILITY_PANEL;
  return appSessionId in panels ? panels[appSessionId] : CLOSED_UTILITY_PANEL;
}

export function openUtilityTool(
  panel: UtilityPanelState | undefined,
  tool: UtilityTool,
  createId: () => string,
  details: Partial<
    Pick<UtilityTab, 'terminalId' | 'cwd' | 'prNumber' | 'artifactId' | TargetKey>
  > & {
    label?: string;
  } = {},
): UtilityPanelState {
  const current = panel ?? CLOSED_UTILITY_PANEL;
  const id = createId();
  // Tab ids are unique within a panel (restoration enforces it), so reopening
  // a multi-instance tool with the id of a live tab — the same pull request
  // clicked twice — activates that tab instead of duplicating it.
  const existing =
    current.tabs.find((tab) => tab.id === id) ??
    (SINGLETON_TOOLS.has(tool) ? current.tabs.find((tab) => tab.tool === tool) : undefined);
  if (existing) {
    const requested = { ...details };
    if (existing.designSystemId && showsBoard(details)) {
      requested.designSystemId = null;
      requested.designSystemVersion = null;
    }
    // A file opened without a line must not keep the last file's line.
    if (existing.fileLine && details.filePath !== undefined) requested.fileLine ??= null;
    const target = Object.fromEntries(
      TARGET_KEYS.filter((key) => requested[key] !== undefined).map((key) => [key, requested[key]]),
    );
    const retarget = TARGET_KEYS.some(
      (key) => requested[key] !== undefined && requested[key] !== existing[key],
    );
    if (!retarget && current.open && current.activeTabId === existing.id) return current;
    return {
      ...current,
      open: true,
      activeTabId: existing.id,
      ...(retarget
        ? {
            tabs: current.tabs.map((tab) => (tab.id === existing.id ? { ...tab, ...target } : tab)),
          }
        : {}),
    };
  }
  const { label, ...rest } = details;
  const tab: UtilityTab = {
    id,
    tool,
    label: label ?? utilityToolLabel(tool, current.tabs),
    ...rest,
  };
  return {
    open: true,
    tabs: [...current.tabs, tab],
    activeTabId: tab.id,
  };
}

// A canvas or frame target without a document asks for the board, so it drops the document.
function showsBoard(details: Partial<Pick<UtilityTab, TargetKey>>): boolean {
  return (
    details.designSystemId === undefined &&
    (details.canvasId !== undefined || details.frameId !== undefined)
  );
}

export function closeUtilityTab(
  panel: UtilityPanelState | undefined,
  tabId: string,
): UtilityPanelState {
  const current = panel ?? CLOSED_UTILITY_PANEL;
  const index = current.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return current;
  const tabs = current.tabs.filter((tab) => tab.id !== tabId);
  if (current.activeTabId !== tabId) return { ...current, tabs };
  const fallback = tabs.length > 0 ? tabs[Math.min(index, tabs.length - 1)] : null;
  return {
    open: tabs.length > 0 && current.open,
    tabs,
    activeTabId: fallback?.id ?? null,
  };
}

export function activateUtilityTab(
  panel: UtilityPanelState | undefined,
  tabId: string,
): UtilityPanelState {
  const current = panel ?? CLOSED_UTILITY_PANEL;
  if (!current.tabs.some((tab) => tab.id === tabId)) return current;
  if (current.open && current.activeTabId === tabId) return current;
  return { ...current, open: true, activeTabId: tabId };
}

export function updateUtilityTab(
  panel: UtilityPanelState | undefined,
  tabId: string,
  details: Partial<Pick<UtilityTab, 'terminalId' | 'cwd' | 'filePath' | 'label'>> & {
    // null returns the agents pane to its list.
    agentId?: string | null;
  },
): UtilityPanelState {
  const current = panel ?? CLOSED_UTILITY_PANEL;
  const index = current.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return current;
  const tabs = [...current.tabs];
  const { agentId, ...rest } = details;
  if (rest.label !== undefined) {
    const others = tabs.filter((tab) => tab.id !== tabId);
    rest.label = numberedLabel(rest.label, others);
  }
  const nextDetails = Object.fromEntries(
    Object.entries(rest as Record<string, unknown>).filter(([, value]) => value !== undefined),
  ) as Partial<UtilityTab>;
  const next = { ...tabs[index], ...nextDetails };
  if (rest.filePath !== undefined) delete next.fileLine;
  if (agentId === null) delete next.agentId;
  else if (agentId !== undefined) next.agentId = agentId;
  tabs[index] = next;
  return { ...current, tabs };
}

export function setUtilityPanelOpen(
  panel: UtilityPanelState | undefined,
  open: boolean,
): UtilityPanelState {
  const current = panel ?? CLOSED_UTILITY_PANEL;
  // Closing the pane closes a document it shows; the board is there next time.
  if (!open)
    return current.open
      ? {
          ...current,
          open: false,
          tabs: current.tabs.map((tab) =>
            tab.designSystemId ? { ...tab, designSystemId: null, designSystemVersion: null } : tab,
          ),
        }
      : current;
  return {
    ...current,
    open: true,
    activeTabId: current.activeTabId ?? current.tabs.at(0)?.id ?? null,
  };
}

export function removeUtilityTool(
  panel: UtilityPanelState | undefined,
  tool: UtilityTool,
): UtilityPanelState {
  const current = panel ?? CLOSED_UTILITY_PANEL;
  const tab = current.tabs.find((candidate) => candidate.tool === tool);
  return tab ? closeUtilityTab(current, tab.id) : current;
}

export function removeSessionPanel(
  panels: Record<string, UtilityPanelState>,
  appSessionId: string,
): Record<string, UtilityPanelState> {
  if (!(appSessionId in panels)) return panels;
  return Object.fromEntries(Object.entries(panels).filter(([id]) => id !== appSessionId));
}

export function sanitizeUtilityPanels(value: unknown): Record<string, UtilityPanelState> {
  if (!isRecord(value)) return {};
  const panels: Record<string, UtilityPanelState> = {};
  for (const [appSessionId, rawPanel] of Object.entries(value)) {
    if (!appSessionId || !isRecord(rawPanel) || !Array.isArray(rawPanel.tabs)) continue;
    const seenIds = new Set<string>();
    const singletonTools = new Set<UtilityTool>();
    const tabs: UtilityTab[] = [];
    for (const rawTab of rawPanel.tabs.slice(0, 16)) {
      if (!isRecord(rawTab)) continue;
      const id = typeof rawTab.id === 'string' ? rawTab.id : '';
      const tool = isUtilityTool(rawTab.tool) ? rawTab.tool : null;
      if (!id || !tool || seenIds.has(id)) continue;
      if (!isRestoredTool(tool)) continue;
      if (SINGLETON_TOOLS.has(tool) && singletonTools.has(tool)) continue;
      seenIds.add(id);
      singletonTools.add(tool);
      const tab: UtilityTab = {
        id,
        tool,
        label:
          typeof rawTab.label === 'string' && rawTab.label.trim()
            ? rawTab.label.slice(0, 80)
            : utilityToolLabel(tool, tabs),
      };
      if (typeof rawTab.terminalId === 'string') tab.terminalId = rawTab.terminalId;
      if (typeof rawTab.filePath === 'string') tab.filePath = rawTab.filePath;
      if (tool === 'document') {
        if (typeof rawTab.artifactId !== 'string' || !rawTab.artifactId) continue;
        tab.artifactId = rawTab.artifactId;
      }
      if (tool === 'pull-request') {
        // The pane is meaningless without its target, so a tab that lost the
        // repository or the number is dropped rather than restored broken.
        const prNumber =
          typeof rawTab.prNumber === 'number' &&
          Number.isInteger(rawTab.prNumber) &&
          rawTab.prNumber > 0
            ? rawTab.prNumber
            : null;
        if (typeof rawTab.cwd !== 'string' || !rawTab.cwd || prNumber === null) continue;
        tab.cwd = rawTab.cwd;
        tab.prNumber = prNumber;
      }
      tabs.push(tab);
    }
    const activeTabId =
      typeof rawPanel.activeTabId === 'string' &&
      tabs.some((tab) => tab.id === rawPanel.activeTabId)
        ? rawPanel.activeTabId
        : (tabs[0]?.id ?? null);
    panels[appSessionId] = {
      open: rawPanel.open === true && tabs.length > 0,
      tabs,
      activeTabId,
    };
  }
  return panels;
}

export function persistUtilityPanels(
  panels: Record<string, UtilityPanelState>,
): Record<string, UtilityPanelState> {
  return Object.fromEntries(
    Object.entries(panels).map(([appSessionId, panel]) => {
      const tabs = panel.tabs
        .filter((tab) => isRestoredTool(tab.tool))
        .map((tab) => {
          const saved: UtilityTab = { id: tab.id, tool: tab.tool, label: tab.label };
          if (tab.filePath !== undefined) saved.filePath = tab.filePath;
          if (tab.artifactId !== undefined) saved.artifactId = tab.artifactId;
          if (tab.tool === 'pull-request') {
            if (tab.cwd !== undefined) saved.cwd = tab.cwd;
            if (tab.prNumber !== undefined) saved.prNumber = tab.prNumber;
          }
          return saved;
        });
      const activeTabId = tabs.some((tab) => tab.id === panel.activeTabId)
        ? panel.activeTabId
        : (tabs[0]?.id ?? null);
      return [
        appSessionId,
        {
          open: panel.open && tabs.length > 0,
          tabs,
          activeTabId,
        },
      ];
    }),
  );
}

export function utilityTerminalCwds(
  panels: Record<string, UtilityPanelState>,
  sessionCwds: Record<string, string | undefined>,
): string[] {
  return Object.entries(panels)
    .flatMap(([appSessionId, panel]) =>
      panel.tabs
        .filter((tab) => tab.tool === 'terminal')
        .map((tab) => tab.cwd ?? sessionCwds[appSessionId]),
    )
    .filter((cwd): cwd is string => Boolean(cwd));
}

// A terminal is a live process and an agents pane follows live work, which a
// restart cannot bring back, and a simulator belongs to a chat only while the
// app runs. A file pane is a glance at something in the chat, which opens it again.
function isRestoredTool(tool: UtilityTool): boolean {
  return tool !== 'terminal' && tool !== 'agents' && tool !== 'simulator' && tool !== 'file';
}

function utilityToolLabel(tool: UtilityTool, tabs: UtilityTab[]): string {
  if (tool === 'agents') return 'Subagents';
  if (tool === 'side') return 'Side chat';
  if (tool === 'pull-request') return 'Pull request';
  if (tool !== 'terminal') return tool[0].toUpperCase() + tool.slice(1);
  const count = tabs.filter((tab) => tab.tool === 'terminal').length;
  return count === 0 ? 'Terminal' : `Terminal ${String(count + 1)}`;
}

// Two terminals in one folder share its name, so the later one is numbered.
function numberedLabel(label: string, others: UtilityTab[]): string {
  const taken = new Set(others.map((tab) => tab.label));
  let numbered = label;
  for (let count = 2; taken.has(numbered); count += 1) numbered = `${label} ${String(count)}`;
  return numbered;
}

function isUtilityTool(value: unknown): value is UtilityTool {
  return (
    value === 'review' ||
    value === 'terminal' ||
    value === 'browser' ||
    value === 'files' ||
    value === 'canvas' ||
    value === 'background' ||
    value === 'side' ||
    value === 'pull-request' ||
    value === 'document'
  );
}

export function terminalTabIds(panels: Record<string, UtilityPanelState>): string {
  const ids: string[] = [];
  for (const panel of Object.values(panels)) {
    for (const tab of panel.tabs) {
      if (tab.tool === 'terminal') ids.push(tab.id);
    }
  }
  return ids.join('\n');
}

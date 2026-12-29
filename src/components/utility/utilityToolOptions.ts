import {
  Background,
  Browser,
  Changes,
  File,
  Files,
  GitPullRequest,
  DesignCanvas,
  Phone,
  FileText,
  SideChat,
  SquareTerminal,
  type IconComponent,
} from '@droidex/icons';
import type { UtilityTool } from '../../lib/utilityPanel';

interface UtilityToolOption {
  label: string;
  // Left out where no icon says it clearly: the word alone names the tool.
  icon?: IconComponent;
  shortcut?: string;
  /** One line under the label in the phone's tool list; picker tools only. */
  description?: string;
}

export const UTILITY_TOOL_OPTIONS: Record<UtilityTool, UtilityToolOption> = {
  review: {
    label: 'Review',
    icon: Changes,
    shortcut: '⌘⇧R',
    description: 'See what changed in the workspace',
  },
  terminal: {
    label: 'Terminal',
    icon: SquareTerminal,
    shortcut: '⌃`',
    description: 'Run commands in the workspace',
  },
  browser: {
    label: 'Browser',
    icon: Browser,
    shortcut: '⌘⇧B',
    description: 'Preview a page beside the chat',
  },
  simulator: { label: 'Simulator', icon: Phone, description: 'Run your iOS app beside the chat' },
  files: {
    label: 'Files',
    icon: Files,
    shortcut: '⌘⇧E',
    description: 'Browse and read the workspace files',
  },
  // A blank one from the picker; a doc in a chat opens its own tab.
  document: {
    label: 'New doc',
    icon: FileText,
    description: 'Write a page and keep it in the Library',
  },
  // Opened from an agent row.
  agents: { label: 'Subagents' },
  // Opened by an artifact card's Open or the design entry point: Canvas belongs
  // to a chat that has designs, not to every chat.
  canvas: { label: 'Canvas', icon: DesignCanvas },
  // Opened from the line under a chat's last reply, or the pane's opening
  // screen, while its commands keep processes running.
  background: { label: 'Background', icon: Background },
  // Opened by `/side`, `/btw`, or a chat's own side-chat action.
  side: { label: 'Side chat', icon: SideChat },
  // Opened from a pull request link: the pane shows the one PR it names.
  'pull-request': { label: 'Pull request', icon: GitPullRequest },
  // Opened from an attachment or a picture in a chat.
  file: { label: 'File', icon: File },
};

/** What the picker offers in every chat. The other tools open from what they show. */
const PICKER_TOOLS: UtilityTool[] = [
  'review',
  'terminal',
  'browser',
  'simulator',
  'files',
  'document',
];

/** Where the pane runs: a phone-width layout, and a Remote client rather than the laptop. */
interface ToolHost {
  phone: boolean;
  remote: boolean;
}

// A phone has no terminal and no Canvas, by product decision, and neither a
// phone nor a Remote browser has the laptop window's native webview.
const NOT_ON_PHONE: ReadonlySet<UtilityTool> = new Set([
  'terminal',
  'browser',
  'simulator',
  'canvas',
]);

/** Whether the tool can open, or show an open tab, on this host. */
export function toolAvailable(tool: UtilityTool, host: ToolHost): boolean {
  if (host.phone && NOT_ON_PHONE.has(tool)) return false;
  return !(host.remote && (tool === 'browser' || tool === 'simulator'));
}

/** The tools the picker offers on this host; the simulator only beside an iOS project. */
export function pickerTools(host: ToolHost, hasIosProject: boolean): UtilityTool[] {
  return PICKER_TOOLS.filter(
    (tool) => toolAvailable(tool, host) && (tool !== 'simulator' || hasIosProject),
  );
}

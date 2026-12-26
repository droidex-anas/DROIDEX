import {
  Background,
  Browser,
  Changes,
  File,
  Files,
  GitPullRequest,
  DesignCanvas,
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
}

export const UTILITY_TOOL_OPTIONS: Record<UtilityTool, UtilityToolOption> = {
  review: { label: 'Review', icon: Changes, shortcut: '⌘⇧R' },
  terminal: { label: 'Terminal', icon: SquareTerminal, shortcut: '⌃`' },
  browser: { label: 'Browser', icon: Browser, shortcut: '⌘⇧B' },
  files: { label: 'Files', icon: Files, shortcut: '⌘⇧E' },
  // A blank one from the picker; a doc in a chat opens its own tab.
  document: { label: 'New doc', icon: FileText },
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
export const PICKER_TOOLS: UtilityTool[] = ['review', 'terminal', 'browser', 'files', 'document'];

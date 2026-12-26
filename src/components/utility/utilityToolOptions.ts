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

export interface UtilityToolOption {
  label: string;
  // Left out where no icon says it clearly: the word alone names the tool.
  icon?: IconComponent;
  shortcut?: string;
}

// What the picker offers: the four tools a session always has.
export const PICKER_TOOLS: UtilityTool[] = ['review', 'terminal', 'browser', 'files'];

export const UTILITY_TOOL_OPTIONS: Record<UtilityTool, UtilityToolOption> = {
  review: { label: 'Review', icon: Changes, shortcut: '⌘⇧R' },
  terminal: { label: 'Terminal', icon: SquareTerminal, shortcut: '⌃`' },
  browser: { label: 'Browser', icon: Browser, shortcut: '⌘⇧B' },
  files: { label: 'Files', icon: Files, shortcut: '⌘⇧E' },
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
  // Opened from a pull request link: the pane shows one PR, so it only exists
  // once a link names one.
  'pull-request': { label: 'Pull request', icon: GitPullRequest },
  // Opened from a doc in a chat, which it shows beside it.
  document: { label: 'Doc', icon: FileText },
  // Opened from an attachment or a picture in a chat, which it shows beside it.
  file: { label: 'File', icon: File },
};

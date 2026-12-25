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
  tool: UtilityTool;
  label: string;
  // Left out where no icon says it clearly: the word alone names the tool.
  icon?: IconComponent;
  shortcut: string;
}

export const UTILITY_TOOL_OPTIONS: UtilityToolOption[] = [
  { tool: 'review', label: 'Review', icon: Changes, shortcut: '⌘⇧R' },
  { tool: 'terminal', label: 'Terminal', icon: SquareTerminal, shortcut: '⌃`' },
  { tool: 'browser', label: 'Browser', icon: Browser, shortcut: '⌘⇧B' },
  { tool: 'files', label: 'Files', icon: Files, shortcut: '⌘⇧E' },
];

// Opened from an agent row, never from the picker: the tool grid stays the
// four tools a session always has.
const AGENTS_TOOL_OPTION: UtilityToolOption = {
  tool: 'agents',
  label: 'Subagents',
  shortcut: '',
};

// Opened by an artifact card's Open or the design entry point, never from the
// picker: Canvas belongs to a chat that has designs, not to every chat.
const CANVAS_TOOL_OPTION: UtilityToolOption = {
  tool: 'canvas',
  label: 'Canvas',
  icon: DesignCanvas,
  shortcut: '',
};

// Opened from the line under a chat's last reply, or the pane's opening screen,
// while its commands keep processes running.
const BACKGROUND_TOOL_OPTION: UtilityToolOption = {
  tool: 'background',
  label: 'Background',
  icon: Background,
  shortcut: '',
};

// Opened by `/side`, `/btw`, or a chat's own side-chat action.
const SIDE_TOOL_OPTION: UtilityToolOption = {
  tool: 'side',
  label: 'Side chat',
  icon: SideChat,
  shortcut: '',
};

// Opened from a pull request link, never from the picker: the pane shows one
// PR, so it only exists once a link names one.
const PULL_REQUEST_TOOL_OPTION: UtilityToolOption = {
  tool: 'pull-request',
  label: 'Pull request',
  icon: GitPullRequest,
  shortcut: '',
};

// Opened from a doc in a chat, which it shows beside it.
const DOCUMENT_TOOL_OPTION: UtilityToolOption = {
  tool: 'document',
  label: 'Doc',
  icon: FileText,
  shortcut: '',
};

// Opened from an attachment or a picture in a chat, which it shows beside it.
const FILE_TOOL_OPTION: UtilityToolOption = {
  tool: 'file',
  label: 'File',
  icon: File,
  shortcut: '',
};

export function utilityToolOption(tool: UtilityTool): UtilityToolOption {
  if (tool === 'agents') return AGENTS_TOOL_OPTION;
  if (tool === 'background') return BACKGROUND_TOOL_OPTION;
  if (tool === 'side') return SIDE_TOOL_OPTION;
  if (tool === 'canvas') return CANVAS_TOOL_OPTION;
  if (tool === 'pull-request') return PULL_REQUEST_TOOL_OPTION;
  if (tool === 'document') return DOCUMENT_TOOL_OPTION;
  if (tool === 'file') return FILE_TOOL_OPTION;
  return UTILITY_TOOL_OPTIONS.find((option) => option.tool === tool) ?? UTILITY_TOOL_OPTIONS[0];
}

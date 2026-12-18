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
  /** One line under the label in the phone's tool list; picker tools only. */
  description?: string;
}

export const UTILITY_TOOL_OPTIONS: UtilityToolOption[] = [
  {
    tool: 'review',
    label: 'Review',
    icon: Changes,
    shortcut: '⌘⇧R',
    description: 'See what changed in the workspace',
  },
  {
    tool: 'terminal',
    label: 'Terminal',
    icon: SquareTerminal,
    shortcut: '⌃`',
    description: 'Run commands in the workspace',
  },
  {
    tool: 'browser',
    label: 'Browser',
    icon: Browser,
    shortcut: '⌘⇧B',
    description: 'Preview a page beside the chat',
  },
  {
    tool: 'files',
    label: 'Files',
    icon: Files,
    shortcut: '⌘⇧E',
    description: 'Browse and read the workspace files',
  },
];

/** Where the pane runs: a phone-width layout, and a Remote client rather than the laptop. */
export interface ToolHost {
  phone: boolean;
  remote: boolean;
}

// A phone has no terminal and no Canvas, by product decision, and neither a
// phone nor a Remote browser has the laptop window's native webview.
const NOT_ON_PHONE: ReadonlySet<UtilityTool> = new Set(['terminal', 'browser', 'canvas']);

/** Whether the tool can open, or show an open tab, on this host. */
export function toolAvailable(tool: UtilityTool, host: ToolHost): boolean {
  if (host.phone && NOT_ON_PHONE.has(tool)) return false;
  return !(host.remote && tool === 'browser');
}

/** The tools the picker offers on this host. */
export function pickerTools(host: ToolHost): UtilityTool[] {
  return UTILITY_TOOL_OPTIONS.map((option) => option.tool).filter((tool) =>
    toolAvailable(tool, host),
  );
}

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

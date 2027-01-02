import type { AgentCursorLook } from '@droidex/protocol';
import type { AppWindow, Call, RunningApp, Screenshot } from './agentDesktop.js';

/** What ComputerUse needs from a desktop: agent-desktop on macOS, WindowsDesktop on Windows. */
export interface DesktopBackend {
  cursorLook(chat: string): AgentCursorLook;
  run(chat: string, args: string[], call?: Call): Promise<unknown>;
  keep(chat: string): void;
  listApps(): Promise<RunningApp[]>;
  windows(bundleId: string): Promise<AppWindow[]>;
  screenshot(windowId: string, format: 'jpeg' | 'png'): Promise<Screenshot>;
  pointInWindow(
    chat: string,
    ref: string,
    window: AppWindow,
  ): Promise<{ x: number; y: number; look: AgentCursorLook } | null>;
  end(chat: string): Promise<void>;
  close(): Promise<void>;
}

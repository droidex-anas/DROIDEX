import type { TranscriptEvent } from '@droidex/protocol';
import { browserToolOf } from './browserTools';
import { isComputerUseTool, isInNoApp } from './computerUseTool';
import { isInNoSimulatorApp, isSimulatorTool } from './simulatorTool';

/** What an agent works in outside its files: the chat's browser or simulator, or an app on the Mac. */
export type AgentScreen = 'browser' | 'computer' | 'simulator';

// Codex's own computer use runs as a script, so its calls are told by their code.
const EXEC_TOOL = /^(?:functions\.exec|mcp__functions__exec)$/;
const FORWARDED_CUA = /\btools\.mcp__cua[-_]repl__js\s*\(/;
const CUA_API = /\bcua\.(?:getApp|getBrowser|getTab|createBrowserTab|getState)\s*\(/;

function isCodexComputerCall(event: TranscriptEvent): boolean {
  if (!EXEC_TOOL.test(event.toolName ?? '')) return false;
  const args = event.toolArgs;
  let code = '';
  if (typeof args === 'string') code = args;
  else if (args && typeof args === 'object' && 'code' in args && typeof args.code === 'string')
    code = args.code;
  return FORWARDED_CUA.test(code) || CUA_API.test(code);
}

/** The screen a tool call works on, if it works on one. */
export function agentScreenOf(call: TranscriptEvent): AgentScreen | null {
  if (browserToolOf(call.toolName)) return 'browser';
  if (isComputerUseTool(call.toolName)) return isInNoApp(call.toolArgs) ? null : 'computer';
  if (isSimulatorTool(call.toolName)) return isInNoSimulatorApp(call.toolArgs) ? null : 'simulator';
  return isCodexComputerCall(call) ? 'computer' : null;
}

import type { ProviderKind } from '@droidex/protocol';
import { harnessCommand } from './codex/codexTurn.js';

// A prompt the harness itself owns as a slash command goes to the CLI exactly
// as typed: a guidance prefix hides the leading slash from the harness's own
// command dispatch (OpenCode requires it explicitly) and from client-side
// matchers. Droid, Claude, Devin, and OpenCode resolve slash commands in the
// CLI or server, so any leading slash passes verbatim; Codex intercepts only
// its harness operations client-side and treats every other slash as ordinary
// model input, which keeps the wrapping.
export function harnessSlashCommand(kind: ProviderKind, prompt: string): boolean {
  if (!prompt.trimStart().startsWith('/')) return false;
  if (kind === 'codex') return harnessCommand(prompt) !== undefined;
  return true;
}

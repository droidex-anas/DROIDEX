import type { ProviderKind } from '@droidex/protocol';
import { harnessCommand } from './codex/codexTurn.js';

// A prompt the harness itself owns as a slash command goes to the CLI exactly
// as typed: a guidance prefix hides the leading slash from the harness's own
// command dispatch (OpenCode requires it explicitly) and from client-side
// matchers. The session's harness command catalog is not available here without
// new state or a round trip, so the test is syntactic, matching how the CLIs
// themselves parse a command: the first token is a slash followed by a command
// name with no further `/` or `.`, which keeps paths like `/tmp/notes.md`
// ordinary prompt text. Codex intercepts only its harness operations
// client-side, so its other slash-prefixed text keeps the wrapping.
export function harnessSlashCommand(kind: ProviderKind, prompt: string): boolean {
  const token = prompt.trimStart().split(/\s/, 1)[0] ?? '';
  if (!/^\/[^\s/.]+$/.test(token)) return false;
  // `/visualize` is DROIDEX's own App command, delivered as prompt text exactly
  // so the guidance wrapping can build on it; no harness owns it.
  if (/^\/visualize$/i.test(token)) return false;
  if (kind === 'codex') return harnessCommand(prompt) !== undefined;
  return true;
}

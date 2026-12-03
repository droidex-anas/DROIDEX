import { basename } from 'node:path';

// `opencode acp` keeps its control plane in a child `opencode serve --stdio`.
// That child is provider plumbing, but its descendants are the session's work:
// hide only the control-plane row, never the opencode-pty/shell subtree.
export function isOpenCodeHarnessProcess(command: string): 'self' | false {
  const [executable, subcommand, ...args] = command.trim().split(/\s+/);
  return basename(executable) === 'opencode' && subcommand === 'serve' && args.includes('--stdio')
    ? 'self'
    : false;
}

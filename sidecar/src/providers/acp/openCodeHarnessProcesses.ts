// `opencode acp` keeps its control plane in a child `opencode serve --stdio`.
// That child is provider plumbing, but its descendants are the session's work:
// hide only the control-plane row, never the opencode-pty/shell subtree.
export function isOpenCodeHarnessProcess(command: string): 'self' | false {
  // ps does not preserve argv boundaries, so a path with spaces cannot be
  // tokenized back into executable and subcommand, so this remains a heuristic
  // inside the OpenCode process tree.
  return /^(?:.*\/)?opencode\s+serve(?:\s+\S+)*\s--stdio(?:\s|$)/.test(command.trim())
    ? 'self'
    : false;
}

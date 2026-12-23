// MCP-style tool names carry a server prefix (`mcp__server__tool`, `server___tool`).
// An explicit `mcp__` prefix wins, so its tool keeps any `___` inside it.
// Categories and labels come from the bare tool, so a namespaced fetch still
// routes as a fetch and `droidex-browser___browser_open` is not a "read".
export function splitToolName(name: string): { server?: string; tool: string } {
  const qualified =
    /^mcp__(.+?)__(.+)$/i.exec(name) ??
    /^(.+)___(.+)$/.exec(name) ??
    /^(.+?)__(.+)$/.exec(name) ??
    /^(droidex[-_]\w+)-[a-f0-9]+_(.+)$/.exec(name);
  if (qualified)
    return { server: qualified[1].replace(/^droidex_/, 'droidex-'), tool: qualified[2] };
  return { tool: name };
}

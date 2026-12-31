/**
 * Something in DROIDEX that a message can link to, as in
 * `[Fix the login](droidex:job/c_1)`. Bot is told how to write these in
 * `sidecar/src/bot/botGuidance.ts`.
 */
export interface AppLink {
  kind: 'job' | 'file' | 'chat' | 'project' | 'teammate';
  id: string;
}

export function parseAppLink(url: string): AppLink | null {
  const [, kind, id] = /^droidex:(job|file|chat|project|teammate)\/([^\s/?#]+)$/.exec(url) ?? [];
  return kind ? { kind: kind as AppLink['kind'], id } : null;
}

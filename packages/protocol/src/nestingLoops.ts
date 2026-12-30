import type { ChatOrganization } from './sidebar.js';

/**
 * Whether nesting a chat under `under` would put it under itself, now or once a
 * chat above it falls back to its starter.
 */
export function nestingLoops(
  appSessionId: string,
  under: string,
  organization: (appSessionId: string) => ChatOrganization | undefined,
  starterOf: (appSessionId: string) => string | undefined,
): boolean {
  const above = new Set([under]);
  for (const id of above) {
    const chosen = organization(id)?.nestedUnder;
    if (chosen === null) continue;
    for (const parent of [chosen, starterOf(id)]) if (parent) above.add(parent);
  }
  return above.has(appSessionId);
}

import type { ArtifactRecord } from '@droidex/protocol';
import type { Action } from '../../hooks/useStore';

/** Shows a Library doc in its own tab beside a chat. */
export function openDocTab(appSessionId: string, doc: ArtifactRecord): Action {
  return {
    type: 'OPEN_UTILITY_TOOL',
    tool: 'document',
    appSessionId,
    tabId: `document:${doc.id}`,
    artifactId: doc.id,
    label: doc.title,
  };
}

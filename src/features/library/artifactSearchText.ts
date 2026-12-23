import type { ArtifactRecord } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../providers/providerIdentity';

/** Everything about an artifact a search can match, in lower case. */
export function artifactSearchText(
  item: ArtifactRecord,
  projectNames?: ReadonlyMap<string, string>,
): string {
  return [
    item.title,
    item.previewText,
    projectNames?.get(item.projectId ?? '') ?? item.projectTitle,
    item.threadTitle ?? '',
    item.modelId ?? '',
    item.authorKind === 'agent' && item.provider ? PROVIDER_LABELS[item.provider] : '',
    item.authorKind === 'user' ? 'You' : 'Agent',
    ...item.tags,
  ]
    .join(' ')
    .toLowerCase();
}

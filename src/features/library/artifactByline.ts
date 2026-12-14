import type { ArtifactRecord } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../providers/providerIdentity';

function artifactAuthor(artifact: ArtifactRecord): string {
  if (artifact.authorKind === 'user') return 'You';
  if (artifact.provider) return PROVIDER_LABELS[artifact.provider];
  if (artifact.designLink) return 'Canvas';
  if (artifact.tags.includes('chat')) return 'Chat';
  if (artifact.tags.includes('project')) return 'Project';
  if (artifact.tags.includes('output')) return 'Session output';
  if (artifact.tags.includes('workspace')) return 'Workspace';
  if (artifact.tags.includes('image')) return 'Generated image';
  return 'Agent';
}

/** Who made it and where: the author, then the chat or project it came from. */
export function artifactByline(artifact: ArtifactRecord, projectTitle?: string) {
  const author = artifactAuthor(artifact);
  const context = [artifact.threadTitle, projectTitle, artifact.modelId].find(
    (label) => label && label !== artifact.title && label !== author,
  );
  const details = Array.from(
    new Set(
      [
        artifact.title,
        [author, artifact.modelId].filter(Boolean).join(' · '),
        projectTitle,
        artifact.threadTitle,
        new Date(artifact.updatedAt).toLocaleString(),
      ].filter(Boolean),
    ),
  ).join('\n');
  return {
    author,
    provider: artifact.authorKind === 'agent' ? artifact.provider : undefined,
    context,
    details,
  };
}

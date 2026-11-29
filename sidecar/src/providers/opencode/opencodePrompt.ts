import { pathToFileURL } from 'node:url';
import type { ContentBlock } from '@agentclientprotocol/sdk/unstable';
import type { ProviderMention } from '@droidex/protocol';

export function openCodePromptContent(
  prompt: string,
  mentions: readonly ProviderMention[] | undefined,
): ContentBlock[] {
  return [
    { type: 'text', text: prompt },
    ...(mentions ?? []).map((mention) =>
      mention.path
        ? {
            type: 'resource_link' as const,
            name: mention.name,
            uri: pathToFileURL(mention.path).href,
          }
        : { type: 'text' as const, text: `@${mention.name}` },
    ),
  ];
}

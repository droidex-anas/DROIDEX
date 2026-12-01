import { pathToFileURL } from 'node:url';
import type { ContentBlock, PromptCapabilities } from '@agentclientprotocol/sdk/unstable';
import type { ProviderMention } from '@droidex/protocol';

export interface OpenCodeForkContext {
  sessionId: string;
  seed: string;
}

export interface OpenCodePromptContext {
  fork?: OpenCodeForkContext;
  guidance?: string;
}

// Guidance rides as assistant-only context, outside the user's message. A
// fork's earlier conversation rides as embedded context so the request stays
// the prompt's own text; ACP allows that block only when OpenCode advertises it.
export function openCodePromptContent(
  prompt: string,
  mentions: readonly ProviderMention[] | undefined,
  context: OpenCodePromptContext | undefined,
  capabilities: PromptCapabilities | undefined,
): ContentBlock[] {
  const mentioned: ContentBlock[] = (mentions ?? []).map((mention) =>
    mention.path
      ? { type: 'resource_link', name: mention.name, uri: pathToFileURL(mention.path).href }
      : { type: 'text', text: `@${mention.name}` },
  );
  const guidance: ContentBlock[] = context?.guidance
    ? [
        {
          type: 'text',
          text: context.guidance,
          annotations: { audience: ['assistant'] },
        },
      ]
    : [];
  if (!context?.fork) return [...guidance, { type: 'text', text: prompt }, ...mentioned];
  const forkContext = `Conversation so far:\n${context.fork.seed}`;
  if (!capabilities?.embeddedContext)
    return [
      ...guidance,
      { type: 'text', text: `${forkContext}\n\nCurrent request:\n${prompt}` },
      ...mentioned,
    ];
  return [
    ...guidance,
    {
      type: 'resource',
      resource: {
        uri: `droidex://fork-seed/${encodeURIComponent(context.fork.sessionId)}`,
        mimeType: 'text/markdown',
        text: forkContext,
      },
    },
    { type: 'text', text: prompt },
    ...mentioned,
  ];
}

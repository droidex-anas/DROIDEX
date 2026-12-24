import { pathToFileURL } from 'node:url';
import type { ContentBlock, PromptCapabilities } from '@agentclientprotocol/sdk/unstable';
import type { ProviderMention } from '@droidex/protocol';
import type { ResolvedTurnAttachment } from '../../library/LibraryService.js';
import { buildAcpAttachmentBlocks, promptWithTurnAttachments } from '../turnAttachments.js';

interface AcpForkContext {
  sessionId: string;
  seed: string;
}

export interface AcpPromptContext {
  fork?: AcpForkContext;
  guidance?: string;
}

// Guidance rides as assistant-only context, outside the user's message. A
// fork's earlier conversation rides as embedded context so the request stays
// the prompt's own text; ACP allows that block only when the agent advertises it.
export function acpPromptContent(
  prompt: string,
  mentions: readonly ProviderMention[] | undefined,
  context: AcpPromptContext | undefined,
  capabilities: PromptCapabilities | undefined,
  attachments?: readonly ResolvedTurnAttachment[],
  noticesOut?: string[],
  harnessLabel?: string,
): ContentBlock[] {
  const effectivePrompt = promptWithTurnAttachments(prompt, attachments);
  const { blocks: attached, notices } = buildAcpAttachmentBlocks(
    attachments,
    capabilities,
    harnessLabel,
  );
  if (noticesOut && notices.length > 0) noticesOut.push(...notices);
  const mentioned: ContentBlock[] = (mentions ?? []).map((mention) =>
    mention.path
      ? { type: 'resource_link', name: mention.name, uri: pathToFileURL(mention.path).href }
      : { type: 'text', text: `@${mention.name}` },
  );
  const guidance: ContentBlock[] = context?.guidance
    ? [{ type: 'text', text: context.guidance, annotations: { audience: ['assistant'] } }]
    : [];
  if (!context?.fork) {
    return [...guidance, { type: 'text', text: effectivePrompt }, ...attached, ...mentioned];
  }
  const forkContext = `Conversation so far:\n${context.fork.seed}`;
  if (!capabilities?.embeddedContext)
    return [
      ...guidance,
      { type: 'text', text: `${forkContext}\n\nCurrent request:\n${effectivePrompt}` },
      ...attached,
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
    { type: 'text', text: effectivePrompt },
    ...attached,
    ...mentioned,
  ];
}

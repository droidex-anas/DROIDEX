import { getSubagentMessages, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { TranscriptEvent } from '@droidex/protocol';
import { dateMs, objectValue } from '../../values.js';
import type { ProviderAgentTranscriptSource } from '../session.js';
import { ClaudeEventMapper } from './claudeEvents.js';

// What the CLI writes above a workflow agent's brief: a note to the model about
// where the text came from, then the text itself, indented.
const WORKFLOW_BRIEF_FRAME = /^\[Workflow harness[^\n]*:\n/;

/**
 * Claude Code runs a workflow's agents out of the conversation's stream and
 * keeps each one's messages in a file of its own, which the SDK reads back in
 * the shape a live message has. A plain agent's steps stream instead, so the
 * app already holds them.
 */
export async function readClaudeAgentTranscript({
  appSessionId,
  parentProviderSessionId,
  cwd,
  providerSessionId,
  group,
}: ProviderAgentTranscriptSource): Promise<TranscriptEvent[] | undefined> {
  if (!group) return undefined;
  // Without a folder the SDK finds the conversation by its id, a little slower.
  const messages = await getSubagentMessages(
    parentProviderSessionId,
    providerSessionId,
    cwd ? { dir: cwd } : {},
  );
  // The CLI clears old records, and one that is gone has nothing to say.
  if (messages.length === 0) return undefined;
  const mapper = new ClaudeEventMapper(appSessionId);
  return messages.flatMap((message) => {
    // The file's own timestamp, which the SDK passes on without declaring.
    const ts = dateMs(Reflect.get(message, 'timestamp') as string | undefined);
    const brief = promptText(message.message);
    const events = brief
      ? [mapper.promptEvent(brief)]
      : mapper.map({ ...message, parent_tool_use_id: null } as SDKMessage);
    return events
      .flatMap(({ transcript }) => transcript ?? [])
      .map((event, index) => ({ ...event, id: `${message.uuid}-${String(index)}`, ts }));
  });
}

function promptText(message: unknown): string | undefined {
  const content = objectValue(message)?.content;
  if (typeof content !== 'string') return undefined;
  return WORKFLOW_BRIEF_FRAME.test(content)
    ? content.replace(WORKFLOW_BRIEF_FRAME, '').replace(/^ {2}/gm, '')
    : content;
}

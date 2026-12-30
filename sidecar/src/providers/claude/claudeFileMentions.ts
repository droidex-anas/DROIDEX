import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ImageBlockParam } from '@anthropic-ai/sdk/resources/messages/messages.js';

import { imageExtension } from '../../imageSignature.js';
import {
  buildClaudeUserMessageContent,
  MAX_NATIVE_IMAGE_BYTES,
  type TurnAttachment,
} from '../turnAttachments.js';

// The composer lists a prompt's files on a line of their own, "@path @path"
// (src/lib/composePrompt.ts). Claude Code ends a bare mention at the first
// space, and reads one with spaces in it only when it is quoted.
const MENTION_LINE = /^@.+$/gm;
const QUOTED_MENTION_LINE = /^@(?:"[^"\n]+"|\S+)(?: @(?:"[^"\n]+"|\S+))*$/gm;

/** A prompt as Claude Code is sent it, with every file it lists in reach of the model. */
export function claudeUserContent(
  prompt: string,
  cwd: string,
  attachments?: readonly TurnAttachment[],
): ReturnType<typeof buildClaudeUserMessageContent> {
  const images: ImageBlockParam[] = [];
  const text = prompt.replace(MENTION_LINE, (line) =>
    line
      .split(/ (?=@)/)
      .map((mention) => {
        const path = mention.slice(1);
        const file = resolve(cwd, path);
        const hasSpace = /\s/.test(path);
        // Quotes cannot hold a quote, and "#" starts a line number even in them.
        const isUnwritable = path.includes('#') || (hasSpace && path.includes('"'));
        if (!(hasSpace || isUnwritable) || !existsSync(file)) return mention;
        if (!isUnwritable) return `@"${path}"`;
        // The model still gets a picture itself, and reads any other file by its path.
        images.push(...imageBlock(file));
        return mention;
      })
      .join(' '),
  );
  const { content, notices } = buildClaudeUserMessageContent(text, attachments);
  if (images.length === 0) return { content, notices };
  const blocks = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content;
  return { content: [...blocks, ...images], notices };
}

/** Inverse of the quoting: a prompt Claude Code saved, as the composer wrote it. */
export function unquoteFileMentions(prompt: string): string {
  return prompt.replace(QUOTED_MENTION_LINE, (line) => line.replace(/@"([^"]+)"/g, '@$1'));
}

function imageBlock(path: string): ImageBlockParam[] {
  try {
    const { size } = statSync(path);
    if (size > MAX_NATIVE_IMAGE_BYTES) return [];
    const bytes = readFileSync(path);
    const type = imageExtension(bytes)?.slice(1).replace('jpg', 'jpeg');
    if (!type) return [];
    const mediaType = `image/${type}` as 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
    return [
      {
        type: 'image',
        source: { type: 'base64', media_type: mediaType, data: bytes.toString('base64') },
      },
    ];
  } catch {
    // A folder, or a file that cannot be read: the prompt still names its path.
    return [];
  }
}

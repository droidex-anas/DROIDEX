import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, resolve } from 'node:path';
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

/**
 * A prompt as Claude Code is sent it, with every file it lists in reach of the
 * model, and a notice for the chat about each one that is not.
 */
export function claudeUserContent(
  prompt: string,
  cwd: string,
  attachments?: readonly TurnAttachment[],
): ReturnType<typeof buildClaudeUserMessageContent> {
  const images: ImageBlockParam[] = [];
  const unsent: string[] = [];
  const text = prompt.replace(MENTION_LINE, (line) =>
    line
      .split(/ (?=@)/)
      .map((mention) => {
        const path = mention.slice(1);
        const file = resolve(cwd, path);
        const hasSpace = /\s/.test(path);
        // Quotes cannot hold a quote, and "#" starts a line number even in them.
        const isUnwritable = path.includes('#') || (hasSpace && path.includes('"'));
        if (!isReadable(file)) {
          if (existsSync(file) || namesMissingFile(path, cwd))
            unsent.push(
              `Could not read "${basename(path)}", so it was not sent. Check that the file still exists and can be opened, then attach it again.`,
            );
          return mention;
        }
        if (!isUnwritable) return hasSpace ? `@"${path}"` : mention;
        // The model still gets a picture itself.
        const image = imageBlock(file);
        if (image.length === 0)
          unsent.push(
            `Only the path of "${basename(path)}" was sent, because Claude Code cannot open a path with # or a quote mark in it. Rename the file or its folder, then attach it again.`,
          );
        images.push(...image);
        return mention;
      })
      .join(' '),
  );
  const built = buildClaudeUserMessageContent(text, attachments);
  const { content } = built;
  const notices = [...unsent, ...built.notices];
  if (images.length === 0) return { content, notices };
  const blocks = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content;
  return { content: [...blocks, ...images], notices };
}

/** Inverse of the quoting: a prompt Claude Code saved, as the composer wrote it. */
export function unquoteFileMentions(prompt: string): string {
  return prompt.replace(QUOTED_MENTION_LINE, (line) => line.replace(/@"([^"]+)"/g, '@$1'));
}

function isReadable(file: string): boolean {
  try {
    accessSync(file, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

// A line may also open with a person, a package, an import or a line range of a
// file ("@/src/a.ts#L10"). A path that went missing starts in a folder that exists.
function namesMissingFile(path: string, cwd: string): boolean {
  const folder = /^[\\/]?[^\\/]+[\\/]/.exec(path)?.[0];
  if (!folder || !existsSync(resolve(cwd, folder))) return false;
  if (!isAbsolute(path)) return /\.\w+$/.test(path);
  return !path.includes('#') || !existsSync(path.split('#', 1)[0] ?? '');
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
    // A folder, or a file that went away since it was checked.
    return [];
  }
}

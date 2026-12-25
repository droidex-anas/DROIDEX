import { open, stat } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';

import { imageExtension } from '../imageSignature.js';
import { MAX_IMAGE_BYTES } from '../toolResultImages.js';
import type { SessionCaller } from './sessionCaller.js';

/**
 * Refuses images the chat they go to could not open or show. The chat reads
 * each file where it is, as it does one attached in the composer.
 */
export async function requireSendableImages(
  caller: SessionCaller,
  paths: readonly string[],
): Promise<void> {
  // DROIDEX shows the user no card for what an outside agent sends, and the
  // chat may open files that agent may not.
  if (paths.length && typeof caller !== 'string')
    throw new Error('An agent outside DROIDEX cannot send images.');
  for (const path of paths) await requireImage(path);
}

async function requireImage(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new Error(`${path} is not an absolute path.`);
  // The chat takes each path from its "@" to the next " @", all on one line.
  if (/ @|[\r\n]/.test(path))
    throw new Error(
      `A message cannot carry a path with " @" or a line break in it. Copy ${path} to a plainer name and send that.`,
    );
  const file = await stat(path);
  if (!file.isFile()) throw new Error(`${path} is not a file.`);
  if (file.size > MAX_IMAGE_BYTES)
    throw new Error(`${path} is over ${String(MAX_IMAGE_BYTES / 1024 / 1024)} MB.`);
  const extension = imageExtension(await firstBytes(path));
  if (!extension) throw new Error(`${path} is not a PNG, JPEG, GIF or WebP image.`);
  // The window, and some harnesses, tell an image by its name.
  if (extname(path).toLowerCase().replace('.jpeg', '.jpg') !== extension)
    throw new Error(
      `${path} is a ${extension} image under another name. Copy it to a name ending in ${extension} and send that.`,
    );
}

async function firstBytes(path: string): Promise<Buffer> {
  const file = await open(path);
  try {
    return (await file.read(Buffer.alloc(12), 0, 12, 0)).buffer;
  } finally {
    await file.close();
  }
}

/**
 * A message's words, then its images as the composer lists files
 * (src/lib/composePrompt.ts), which is how the window finds them again.
 */
export function messageBody(text: string, images: readonly string[]): string {
  return [text, images.map((path) => `@${path}`).join(' ')].filter(Boolean).join('\n\n');
}

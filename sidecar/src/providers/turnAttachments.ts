import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ContentBlock, PromptCapabilities } from '@agentclientprotocol/sdk/unstable';
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages/messages.js';
import type { Base64ImageSource, DocumentSource } from '@factory/droid-sdk/node';
import type { ResolvedTurnAttachment } from '../library/LibraryService.js';

/** A picture DROIDEX took of what the user was looking at as they sent the prompt. */
export interface TurnPicture {
  /** What it shows, in words for the model. */
  about: string;
  /** Base64. */
  data: string;
  mimeType: 'image/jpeg';
}

/** What goes with one prompt: a Library file the user attached, or such a picture. */
export type TurnAttachment = ResolvedTurnAttachment | TurnPicture;

export const isTurnPicture = (att: TurnAttachment): att is TurnPicture => 'about' in att;

type NativeImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

const NATIVE_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set<NativeImageMediaType>([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

const MAX_NATIVE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_NATIVE_PDF_BYTES = 10 * 1024 * 1024;

function escapeAttr(value: string): string {
  return value
    .replaceAll('"', "'")
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

const FILES_OPEN = '<attached-library-files>';
const FILES_CLOSE = '</attached-library-files>';
const SCREEN_OPEN = '<simulator-screen>';
const SCREEN_CLOSE = '</simulator-screen>';

/**
 * Appends to the outgoing model prompt what its attachments are, without mutating
 * the visible chat transcript. Library files go by their exact versioned local
 * paths, so every harness can read the exact bytes via its file tools.
 */
export function promptWithTurnAttachments(
  prompt: string,
  attachments?: readonly TurnAttachment[],
): string {
  if (!attachments?.length) return prompt;
  const files = attachments.filter((att): att is ResolvedTurnAttachment => !isTurnPicture(att));
  const pictures = attachments.filter(isTurnPicture);
  return [
    prompt.trim() && prompt,
    files.length > 0 && libraryFilesBlock(files),
    ...pictures.map(({ about }) => [SCREEN_OPEN, about, SCREEN_CLOSE].join('\n')),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function libraryFilesBlock(files: readonly ResolvedTurnAttachment[]): string {
  const lines = files.map(
    (att) =>
      `- title="${escapeAttr(att.title)}" version="v${String(att.version)}" filename="${escapeAttr(att.filename)}" mime="${escapeAttr(att.mimeType)}" path="${att.path}"`,
  );
  return [
    FILES_OPEN,
    'Exact versioned Library files attached to this message (scoped to this turn only; read directly from path when needed):',
    ...lines,
    ...(files.some(({ isFolder }) => isFolder)
      ? [
          "A design's path is the folder of its saved source files. Read them to see the design, and never edit them there.",
        ]
      : []),
    FILES_CLOSE,
  ].join('\n');
}

/** Inverse of promptWithTurnAttachments: a stored prompt as it was before them. */
export function promptWithoutTurnAttachments(prompt: string): string {
  return withoutLastBlock(
    withoutLastBlock(prompt, SCREEN_OPEN, SCREEN_CLOSE),
    FILES_OPEN,
    FILES_CLOSE,
  );
}

function withoutLastBlock(prompt: string, open: string, close: string): string {
  if (!prompt.endsWith(close)) return prompt;
  const start = prompt.lastIndexOf(open);
  return start === -1 ? prompt : prompt.slice(0, start).trimEnd();
}

// The files a prompt ends with, as the composer lists them (src/lib/composePrompt.ts):
// "@path @path" in a paragraph of its own.
const FILES_LINE = /(?<=^|\n\n)@.*$/;

/**
 * Claude Code ends a bare @path at its first space, so a path with one is quoted.
 * Words typed after an @ look the same, and only a path names a file that exists.
 */
function quoteFilePaths(prompt: string, cwd: string): string {
  return prompt.replace(FILES_LINE, (line) =>
    line
      .split(/ (?=@)/)
      .map((mention) => {
        const path = mention.slice(1);
        return /\s/.test(path) && !path.includes('"') && existsSync(resolve(cwd, path))
          ? `@"${path}"`
          : mention;
      })
      .join(' '),
  );
}

/** Inverse of quoteFilePaths, for a prompt as Claude Code stored it. */
export function unquoteFilePaths(stored: string): string {
  const prompt = promptWithoutTurnAttachments(stored);
  const unquoted = prompt.replace(FILES_LINE, (line) =>
    line.replace(/(?<=^| )@"([^"]+)"(?= @|$)/g, (mention, path: string) =>
      /\s/.test(path) ? `@${path}` : mention,
    ),
  );
  return unquoted + stored.slice(prompt.length);
}

function normalizeNativeImageMime(mimeType: string): NativeImageMediaType | null {
  const normalized = mimeType.trim().toLowerCase().split(';', 1)[0]?.trim() ?? '';
  if (normalized === 'image/jpg') return 'image/jpeg';
  if (NATIVE_IMAGE_MIME_TYPES.has(normalized)) return normalized as NativeImageMediaType;
  return null;
}

type Base64ImageReadResult =
  | { ok: true; data: string; mediaType: NativeImageMediaType }
  | { ok: false; notice: string };

function readNativeBase64Image(att: TurnAttachment): Base64ImageReadResult {
  if (isTurnPicture(att)) return { ok: true, data: att.data, mediaType: att.mimeType };
  const mediaType = normalizeNativeImageMime(att.mimeType);
  if (!mediaType) {
    return {
      ok: false,
      notice: `Native image viewing does not support ${att.mimeType} for "${att.title}"; attached its exact file path instead.`,
    };
  }
  if (att.sizeBytes > MAX_NATIVE_IMAGE_BYTES) {
    return {
      ok: false,
      notice: `"${att.title}" exceeds the 10 MB inline image limit; attached its exact file path instead.`,
    };
  }
  try {
    const bytes = readFileSync(att.path);
    if (bytes.byteLength > MAX_NATIVE_IMAGE_BYTES) {
      return {
        ok: false,
        notice: `"${att.title}" exceeds the 10 MB inline image limit; attached its exact file path instead.`,
      };
    }
    return { ok: true, data: bytes.toString('base64'), mediaType };
  } catch {
    return {
      ok: false,
      notice: `Could not read "${att.title}" bytes for inline image preview; attached its exact file path instead.`,
    };
  }
}

export function buildClaudeUserMessageContent(
  text: string,
  cwd: string,
  attachments?: readonly TurnAttachment[],
): { content: string | ContentBlockParam[]; notices: string[] } {
  const prompt = quoteFilePaths(text, cwd);
  if (!attachments || attachments.length === 0) {
    return { content: prompt, notices: [] };
  }
  const effectivePrompt = promptWithTurnAttachments(prompt, attachments);
  const imageBlocks: ContentBlockParam[] = [];
  const notices: string[] = [];

  for (const att of attachments) {
    if (!isTurnPicture(att) && !att.isImage) continue;
    const encoded = readNativeBase64Image(att);
    if (encoded.ok) {
      imageBlocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: encoded.mediaType,
          data: encoded.data,
        },
      });
    } else {
      notices.push(encoded.notice);
    }
  }

  if (imageBlocks.length === 0) {
    return { content: effectivePrompt, notices };
  }
  return {
    content: [{ type: 'text', text: effectivePrompt }, ...imageBlocks],
    notices,
  };
}

export function buildDroidTurnMedia(attachments?: readonly TurnAttachment[]): {
  images: Base64ImageSource[];
  files: DocumentSource[];
  notices: string[];
} {
  if (!attachments || attachments.length === 0) {
    return { images: [], files: [], notices: [] };
  }
  const images: Base64ImageSource[] = [];
  const files: DocumentSource[] = [];
  const notices: string[] = [];

  for (const att of attachments) {
    if (isTurnPicture(att) || att.isImage) {
      const encoded = readNativeBase64Image(att);
      if (encoded.ok) {
        images.push({
          type: 'base64',
          data: encoded.data,
          mediaType: encoded.mediaType,
        });
      } else {
        notices.push(encoded.notice);
      }
      continue;
    }
    if (att.mimeType.toLowerCase() === 'application/pdf' && att.sizeBytes <= MAX_NATIVE_PDF_BYTES) {
      try {
        const bytes = readFileSync(att.path);
        if (bytes.byteLength <= MAX_NATIVE_PDF_BYTES) {
          files.push({
            type: 'base64',
            mediaType: 'application/pdf',
            data: bytes.toString('base64'),
            name: att.filename,
            path: att.path,
          });
        }
      } catch {
        notices.push(`Could not inline PDF "${att.title}"; attached its exact file path instead.`);
      }
    }
  }

  return { images, files, notices };
}

type CodexImageInput = { type: 'localImage'; path: string } | { type: 'image'; url: string };

export function buildCodexImageInputs(attachments?: readonly TurnAttachment[]): {
  inputs: CodexImageInput[];
  notices: string[];
} {
  if (!attachments || attachments.length === 0) return { inputs: [], notices: [] };
  const inputs: CodexImageInput[] = [];
  const notices: string[] = [];
  for (const att of attachments) {
    if (isTurnPicture(att)) {
      inputs.push({ type: 'image', url: `data:${att.mimeType};base64,${att.data}` });
      continue;
    }
    if (!att.isImage) continue;
    const mediaType = normalizeNativeImageMime(att.mimeType);
    if (!mediaType) {
      notices.push(
        `Codex native image input does not support ${att.mimeType} for "${att.title}"; attached its exact file path instead.`,
      );
      continue;
    }
    inputs.push({ type: 'localImage', path: att.path });
  }
  return { inputs, notices };
}

export function buildAcpAttachmentBlocks(
  attachments: readonly TurnAttachment[] | undefined,
  capabilities: PromptCapabilities | undefined,
  harnessLabel = 'This harness',
): { blocks: ContentBlock[]; notices: string[] } {
  if (!attachments || attachments.length === 0) return { blocks: [], notices: [] };
  const blocks: ContentBlock[] = [];
  const notices: string[] = [];
  const supportsImage = capabilities?.image === true;

  for (const att of attachments) {
    if (isTurnPicture(att)) {
      if (supportsImage) blocks.push({ type: 'image', data: att.data, mimeType: att.mimeType });
      continue;
    }
    // A design is a folder, which a link cannot carry; the prompt names its path.
    if (att.isFolder) continue;
    if (att.isImage) {
      if (supportsImage) {
        const encoded = readNativeBase64Image(att);
        if (encoded.ok) {
          blocks.push({
            type: 'image',
            data: encoded.data,
            mimeType: encoded.mediaType,
          });
          continue;
        }
        notices.push(encoded.notice);
      } else {
        notices.push(
          `${harnessLabel} does not advertise native image input; attached "${att.title}" as a file link instead.`,
        );
      }
    }
    blocks.push({
      type: 'resource_link',
      name: att.filename,
      uri: pathToFileURL(att.path).href,
      mimeType: att.mimeType,
    });
  }

  return { blocks, notices };
}

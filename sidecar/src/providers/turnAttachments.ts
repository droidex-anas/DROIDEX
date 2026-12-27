import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { ContentBlock, PromptCapabilities } from '@agentclientprotocol/sdk/unstable';
import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages/messages.js';
import type { Base64ImageSource, DocumentSource } from '@factory/droid-sdk/node';
import { FOLDER_MIME, type ResolvedTurnAttachment } from '../library/LibraryService.js';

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

/**
 * Appends exact versioned local file paths for attached Library files to the
 * outgoing model prompt so every harness can read the exact bytes via its file
 * tools (without mutating the visible chat transcript).
 */
export function promptWithTurnAttachments(
  prompt: string,
  attachments?: readonly ResolvedTurnAttachment[],
): string {
  if (!attachments || attachments.length === 0) return prompt;
  const lines = attachments.map(
    (att) =>
      `- title="${escapeAttr(att.title)}" version="v${String(att.version)}" filename="${escapeAttr(att.filename)}" mime="${escapeAttr(att.mimeType)}" path="${att.path}"`,
  );
  const block = [
    FILES_OPEN,
    'Exact versioned Library files attached to this message (scoped to this turn only; read directly from path when needed):',
    ...lines,
    ...(attachments.some(({ mimeType }) => mimeType === FOLDER_MIME)
      ? [
          "A design's path is the folder of its saved source files. Read them to see the design, and never edit them there.",
        ]
      : []),
    FILES_CLOSE,
  ].join('\n');
  return prompt.trim() ? `${prompt}\n\n${block}` : block;
}

/** Inverse of promptWithTurnAttachments: a stored prompt as it was before the paths. */
export function promptWithoutTurnAttachments(prompt: string): string {
  if (!prompt.endsWith(FILES_CLOSE)) return prompt;
  const start = prompt.lastIndexOf(FILES_OPEN);
  return start === -1 ? prompt : prompt.slice(0, start).trimEnd();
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

function readNativeBase64Image(att: ResolvedTurnAttachment): Base64ImageReadResult {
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
  prompt: string,
  attachments?: readonly ResolvedTurnAttachment[],
): { content: string | ContentBlockParam[]; notices: string[] } {
  if (!attachments || attachments.length === 0) {
    return { content: prompt, notices: [] };
  }
  const effectivePrompt = promptWithTurnAttachments(prompt, attachments);
  const imageBlocks: ContentBlockParam[] = [];
  const notices: string[] = [];

  for (const att of attachments) {
    if (!att.isImage) continue;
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

export function buildDroidTurnMedia(attachments?: readonly ResolvedTurnAttachment[]): {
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
    if (att.isImage) {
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

export function buildCodexImageInputs(attachments?: readonly ResolvedTurnAttachment[]): {
  inputs: { type: 'localImage'; path: string }[];
  notices: string[];
} {
  if (!attachments || attachments.length === 0) return { inputs: [], notices: [] };
  const inputs: { type: 'localImage'; path: string }[] = [];
  const notices: string[] = [];
  for (const att of attachments) {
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
  attachments: readonly ResolvedTurnAttachment[] | undefined,
  capabilities: PromptCapabilities | undefined,
  harnessLabel = 'This harness',
): { blocks: ContentBlock[]; notices: string[] } {
  if (!attachments || attachments.length === 0) return { blocks: [], notices: [] };
  const blocks: ContentBlock[] = [];
  const notices: string[] = [];
  const supportsImage = capabilities?.image === true;

  for (const att of attachments) {
    // A design is a folder, which a link cannot carry; the prompt names its path.
    if (att.mimeType === FOLDER_MIME) continue;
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

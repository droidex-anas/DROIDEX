import { readFilePreview, writeDocumentFile } from '../../lib/desktop';
import type { DocCopy, DocSource } from './docSession';

const BOM = '\uFEFF';

/**
 * A Markdown file as the editor holds it, with plain line breaks. The stamp is
 * the file's exact text. A file that would not come back the same, such as one
 * with mixed line breaks or bytes that are not UTF-8, is not editable.
 */
export function fileDocCopy(title: string, raw: string): DocCopy {
  const text = raw.replace(BOM, '').replaceAll('\r\n', '\n');
  const editable = !raw.includes('\uFFFD') && !text.includes('\r') && fileText(text, raw) === raw;
  return { title, text, stamp: raw, editable };
}

/** Edited text with the byte order mark and line breaks of the file it came from. */
function fileText(text: string, raw: string): string {
  const lines = raw.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text;
  return raw.startsWith(BOM) ? BOM + lines : lines;
}

export function fileDocSource(accessToken: string, relative: string, title: string): DocSource {
  return {
    read: async () => {
      const { text } = await readFilePreview(accessToken, relative);
      if (text === undefined) throw new Error('This file can no longer be read as text.');
      return fileDocCopy(title, text);
    },
    write: async ({ text }, { stamp }) => {
      const next = fileText(text, stamp);
      await writeDocumentFile(accessToken, relative, stamp, next);
      return fileDocCopy(title, next);
    },
  };
}

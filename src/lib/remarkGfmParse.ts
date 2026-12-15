import { gfmFromMarkdown } from 'mdast-util-gfm';
import { gfm } from 'micromark-extension-gfm';

/** Where the Markdown parser looks for extra syntax. */
interface ParserData {
  micromarkExtensions?: unknown[];
  fromMarkdownExtensions?: unknown[];
}

/**
 * GitHub-flavoured Markdown for reading only. remark-gfm also registers the
 * half that writes Markdown back out, which the app never does and which
 * would sit in the first-load chunk.
 */
export function remarkGfmParse(this: { data(): object }) {
  const data: ParserData = this.data();
  (data.micromarkExtensions ??= []).push(gfm());
  (data.fromMarkdownExtensions ??= []).push(gfmFromMarkdown());
}

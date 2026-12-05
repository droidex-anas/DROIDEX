export type ContentSegment =
  | { type: 'markdown'; value: string }
  | { type: 'json-render'; value: string };

const JSON_RENDER_RE = /<json-render>\s*(\{[\s\S]*?)<\/json-render>/g;

export function splitJsonRender(text: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  JSON_RENDER_RE.lastIndex = 0;
  while ((match = JSON_RENDER_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'markdown', value: text.slice(lastIndex, match.index) });
    }
    segments.push({ type: 'json-render', value: match[1] });
    lastIndex = match.index + match[0].length;
  }

  let tail = text.slice(lastIndex);
  // A still-streaming render has an opening tag without a close: hide the partial
  // JSON rather than dumping it as raw text, and keep any text before it. Only do
  // this when the tag is genuinely starting a render block (its JSON has begun);
  // a literal mention in prose like "use <json-render> tags" is kept as-is.
  const openIdx = tail.indexOf('<json-render>');
  if (openIdx !== -1) {
    const after = tail.slice(openIdx + '<json-render>'.length).trimStart();
    if (after.startsWith('{')) tail = tail.slice(0, openIdx);
  }
  if (tail) segments.push({ type: 'markdown', value: tail });

  return segments;
}

export function hasJsonRender(text: string): boolean {
  return /<json-render>\s*\{/.test(text);
}

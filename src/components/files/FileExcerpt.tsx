import { cleanMarkdownExcerpt, parseDelimitedTable } from '../../features/library/libraryFormat';
import { fileKindInfo, isDelimited } from '../../lib/fileKind';
import { PAGE_ZOOM } from './pageZoom';
import { SheetThumbnail } from './SheetThumbnail';

/** A text file's first rows or lines, as a small page. */
export function FileExcerpt({ name, text }: { name: string; text: string }) {
  if (isDelimited(name)) {
    const { headers, rows } = parseDelimitedTable(text, {
      maxRows: 7,
      maxCols: 4,
      delimiter: /\.tsv$/i.test(name) ? '\t' : ',',
    });
    return <SheetThumbnail rows={[headers, ...rows]} compact />;
  }
  const prose = /\.(?:md|markdown)$/i.test(name);
  const lines = prose ? cleanMarkdownExcerpt(text, 12) : text.split(/\r?\n/, 12);
  const code = fileKindInfo(name).kind !== 'text';
  return (
    <span
      aria-hidden="true"
      style={{ zoom: PAGE_ZOOM }}
      className={`absolute inset-0 block overflow-hidden bg-surface p-3 text-left text-caption text-secondary ${
        code ? 'whitespace-pre font-mono' : ''
      }`}
    >
      {lines.map((line, index) => (
        <span key={index} className={`block ${prose && index === 0 ? 'text-primary' : ''}`}>
          {line || ' '}
        </span>
      ))}
    </span>
  );
}

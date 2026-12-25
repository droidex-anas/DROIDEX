import { PAGE_ZOOM } from './pageZoom';

const COMPACT_COLUMNS = 3;

/** The first cells of a sheet. `compact` fits an attachment card: smaller, with no row numbers. */
export function SheetThumbnail({ rows, compact = false }: { rows: string[][]; compact?: boolean }) {
  if (!rows.length)
    return (
      <div className="flex size-full items-center justify-center text-caption text-muted">
        Empty sheet
      </div>
    );
  const widest = Math.max(...rows.map((row) => row.length));
  const columns = compact ? Math.min(widest, COMPACT_COLUMNS) : widest;
  return (
    <div
      className="absolute inset-0 overflow-hidden bg-surface"
      style={compact ? { zoom: PAGE_ZOOM } : undefined}
    >
      <table className="w-full table-fixed text-left text-caption tabular-nums">
        <tbody className="divide-y divide-divider">
          {rows.map((row, index) => (
            <tr
              key={index}
              className={
                index === 0
                  ? 'divide-x divide-divider bg-elevated text-primary'
                  : 'divide-x divide-divider text-secondary'
              }
            >
              {!compact && (
                <td className="w-7 bg-elevated/50 px-1 py-1 text-center text-muted">
                  {index === 0 ? '' : index}
                </td>
              )}
              {Array.from({ length: columns }, (_, column) => (
                <td key={column} className="truncate px-2 py-1">
                  {row[column]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

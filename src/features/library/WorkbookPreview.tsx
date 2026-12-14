import { StickyNote } from '@droidex/icons';
import { useEffect, useState } from 'react';
import { PreviewLoading, PreviewProblem } from '../../components/files/PreviewStatus';
import { XlsxPreview } from '../../components/files/XlsxPreview';

export function SheetThumbnail({ rows }: { rows: string[][] }) {
  if (!rows.length)
    return (
      <div className="flex size-full items-center justify-center text-caption text-muted">
        Empty sheet
      </div>
    );
  const columns = Math.max(...rows.map((row) => row.length));
  return (
    <div className="size-full overflow-hidden bg-surface">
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
              <td className="w-7 bg-elevated/50 px-1 py-1 text-center text-muted">
                {index === 0 ? '' : index}
              </td>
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

export function WorkbookPreview({
  url,
  compact = false,
}: {
  url: string | null;
  compact?: boolean;
}) {
  const [data, setData] = useState<Uint8Array | string[][] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    let worker: Worker | undefined;
    setData(null);
    setFailed(false);
    const fail = () => {
      worker?.terminate();
      if (!controller.signal.aborted) setFailed(true);
    };
    void fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Spreadsheet unavailable');
        const bytes = await response.arrayBuffer();
        if (controller.signal.aborted) return;
        if (!compact) {
          setData(new Uint8Array(bytes));
          return;
        }
        // Parsing a large worksheet must not stall scrolling. Unmounting a
        // virtual row cancels both the download and any in-flight decoding.
        worker = new Worker(new URL('./workbookThumbnail.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = ({ data: rows }: MessageEvent<string[][] | null>) => {
          worker?.terminate();
          if (controller.signal.aborted) return;
          if (rows) setData(rows);
          else setFailed(true);
        };
        worker.onerror = fail;
        worker.postMessage(bytes, [bytes]);
      })
      .catch(fail);
    return () => {
      controller.abort();
      worker?.terminate();
    };
  }, [url, compact]);
  if (failed || !url)
    return compact ? (
      <div className="flex size-full items-center justify-center text-muted">
        <StickyNote className="size-icon-lg" aria-label="Preview unavailable" />
      </div>
    ) : (
      <PreviewProblem
        title="Couldn't preview this workbook"
        detail="Download it from Artifact actions to open it locally."
      />
    );
  if (!data) return <PreviewLoading label="Reading spreadsheet…" />;
  return Array.isArray(data) ? <SheetThumbnail rows={data} /> : <XlsxPreview bytes={data} />;
}

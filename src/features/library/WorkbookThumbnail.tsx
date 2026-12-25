import { useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import { SheetThumbnail } from '../../components/files/SheetThumbnail';

/** A workbook's first cells. `fallback` stands in while they are read, and when they cannot be. */
export function WorkbookThumbnail({
  source,
  load,
  fallback,
  compact,
}: {
  /** Names the bytes `load` returns; another name reads them again. */
  source: string;
  load: (signal: AbortSignal) => Promise<ArrayBuffer>;
  fallback: ReactNode;
  compact?: boolean;
}) {
  const [read, setRead] = useState<{ source: string; rows: string[][] } | null>(null);
  const loadBytes = useEffectEvent(load);
  useEffect(() => {
    const controller = new AbortController();
    let worker: Worker | undefined;
    loadBytes(controller.signal)
      .then((bytes) => {
        if (controller.signal.aborted) return;
        // Parsing a large worksheet must not stall scrolling. Unmounting a
        // virtual row cancels both the download and any in-flight decoding.
        worker = new Worker(new URL('./workbookThumbnail.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = ({ data: rows }: MessageEvent<string[][] | null>) => {
          worker?.terminate();
          if (rows && !controller.signal.aborted) setRead({ source, rows });
        };
        worker.onerror = () => worker?.terminate();
        worker.postMessage(bytes, [bytes]);
      })
      // The fallback already says what the file is.
      .catch(() => undefined);
    return () => {
      controller.abort();
      worker?.terminate();
    };
  }, [source]);
  return read?.source === source && read.rows.length > 0 ? (
    <SheetThumbnail rows={read.rows} compact={compact} />
  ) : (
    fallback
  );
}

export async function fetchWorkbook(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error('Spreadsheet unavailable');
  return response.arrayBuffer();
}

import { useEffect, useState } from 'react';
import { PreviewLoading, PreviewProblem } from '../../components/files/PreviewStatus';
import { XlsxPreview } from '../../components/files/XlsxPreview';
import { fetchWorkbook } from './WorkbookThumbnail';

export function WorkbookPreview({ url }: { url: string | null }) {
  const [data, setData] = useState<Uint8Array | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    setData(null);
    setFailed(false);
    fetchWorkbook(url, controller.signal).then(
      (bytes) => {
        if (!controller.signal.aborted) setData(new Uint8Array(bytes));
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => {
      controller.abort();
    };
  }, [url]);
  if (failed || !url)
    return (
      <PreviewProblem
        title="Couldn't preview this workbook"
        detail="Download it from Artifact actions to open it locally."
      />
    );
  return data ? <XlsxPreview bytes={data} /> : <PreviewLoading label="Reading spreadsheet…" />;
}

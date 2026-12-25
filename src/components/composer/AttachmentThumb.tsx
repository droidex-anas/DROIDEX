import { useEffect, useState } from 'react';
import { WorkbookThumbnail } from '../../features/library/WorkbookThumbnail';
import { readAttachmentExcerpt, readAttachmentPreview } from '../../lib/desktop';
import { fileKindInfo } from '../../lib/fileKind';
import { attachmentFilePath, fileThumbSrc, imageSrc, imageThumbSrc } from '../../lib/localImage';
import { FileMark } from '../files/FileMark';
import { FileThumb, showsExcerpt } from '../files/FileThumb';

/** The picture on an attached file's card. */
export function AttachmentThumb({
  path,
  fileName,
  workspaceRoot,
}: {
  path: string;
  fileName: string;
  workspaceRoot?: string | null;
}) {
  const filePath = attachmentFilePath(path, workspaceRoot);
  const excerpt = useExcerpt(filePath !== null && showsExcerpt(fileName) ? filePath : null);
  if (filePath !== null && /\.xlsx$/i.test(fileName))
    return (
      <WorkbookThumbnail
        source={filePath}
        compact
        load={() => readWorkbook(filePath)}
        fallback={<FileMark name={fileName} large />}
      />
    );
  const src =
    fileKindInfo(fileName).kind === 'image'
      ? (imageThumbSrc(path, 512, workspaceRoot) ?? imageSrc(path, workspaceRoot))
      : fileThumbSrc(path, workspaceRoot);
  return <FileThumb name={fileName} src={src} excerpt={excerpt} />;
}

// A few cells are not worth reading a huge workbook for; it keeps its mark.
const MAX_THUMB_WORKBOOK_BYTES = 2 * 1024 * 1024;

async function readWorkbook(path: string): Promise<ArrayBuffer> {
  const { data } = await readAttachmentPreview(path, MAX_THUMB_WORKBOOK_BYTES);
  if (!data) throw new Error('Spreadsheet unavailable');
  return new Uint8Array(data).buffer;
}

function useExcerpt(path: string | null): string {
  const [read, setRead] = useState<{ path: string; text: string } | null>(null);
  useEffect(() => {
    if (path === null) return;
    let active = true;
    readAttachmentExcerpt(path).then(
      (text) => {
        if (active) setRead({ path, text: text ?? '' });
      },
      // The file is gone or unreadable; its mark stays, and opening it says why.
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [path]);
  return read !== null && read.path === path ? read.text : '';
}

import { useEffect, useState } from 'react';
import { FileMark } from '../../components/files/FileMark';
import { FileThumb, showsExcerpt } from '../../components/files/FileThumb';
import { fileThumbSrc } from '../../lib/localImage';
import { readLibraryArtifact } from './libraryClient';
import { useLibraryObjectUrl } from './useLibrary';
import { fetchWorkbook, WorkbookThumbnail } from './WorkbookThumbnail';

/** The picture of a Library file, at the version it is shown in. */
export function LibraryFileThumb({
  id,
  version,
  fileName,
  excerpt,
  compact,
}: {
  id: string;
  version: number | undefined;
  fileName: string;
  excerpt: string;
  /** On an attachment card, which is smaller than a Library one. */
  compact?: boolean;
}) {
  const url = useLibraryObjectUrl()(id, { version });
  const src = useStoredFileThumb(id, version, fileName);
  if (url && /\.xlsx$/i.test(fileName))
    return (
      <WorkbookThumbnail
        source={url}
        load={(signal) => fetchWorkbook(url, signal)}
        compact={compact}
        fallback={<FileMark name={fileName} large />}
      />
    );
  return <FileThumb name={fileName} src={src} excerpt={excerpt} />;
}

// The OS draws a stored file from its path, which only the Library knows.
function useStoredFileThumb(id: string, version: number | undefined, fileName: string) {
  const drawn = !showsExcerpt(fileName) && fileThumbSrc(`/${fileName}`) !== null;
  const [found, setFound] = useState<{ key: string; src: string | null } | null>(null);
  const key = `${id}:${String(version)}`;
  useEffect(() => {
    if (!drawn) return;
    let active = true;
    readLibraryArtifact(id, version).then(
      ({ objectPath }) => {
        if (active) setFound({ key, src: objectPath ? fileThumbSrc(objectPath) : null });
      },
      // The file's mark stays.
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [drawn, id, version, key]);
  return found?.key === key ? found.src : null;
}

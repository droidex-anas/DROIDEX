import { useEffect, useState } from 'react';
import { Copy } from '@droidex/icons';
import { startFocusedPoll } from '../../hooks/useDocumentVisible';
import { copyText } from '../../lib/sessionClipboard';
import { DocPage, DocStatus } from '../documents/DocPage';
import { openDocSession } from '../documents/docSession';
import { fileDocCopy, fileDocSource } from '../documents/fileDocSource';
import { PanelHeader } from '../ui/PanelHeader';
import { WorkspaceHeaderButton } from '../WorkspaceHeaderButton';

const FOLLOW_MS = 2500;
const UNFOCUSED_STRIDE = 2;

/** A Markdown file on the document page. It follows the file, which an agent may be writing. */
export function MarkdownFilePage({
  accessToken,
  relative,
  fileName,
  text,
}: {
  accessToken: string;
  relative: string;
  fileName: string;
  text: string;
}) {
  const [session] = useState(() =>
    openDocSession(
      `file:${accessToken}:${relative}`,
      fileDocSource(accessToken, relative, fileName),
      fileDocCopy(fileName, text),
    ),
  );
  useEffect(
    () =>
      startFocusedPoll(FOLLOW_MS, UNFOCUSED_STRIDE, () => {
        // A file that is gone for now, as in a branch switch, keeps the page as it is.
        session.refresh().catch(() => undefined);
      }),
    [session],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHeader>
        <DocStatus session={session} />
        <WorkspaceHeaderButton
          label="Copy as Markdown"
          icon={Copy}
          onClick={() => {
            copyText(session.getState().text, 'Copied as Markdown.');
          }}
        />
      </PanelHeader>
      <div className="min-h-0 flex-1">
        <DocPage session={session} />
      </div>
    </div>
  );
}

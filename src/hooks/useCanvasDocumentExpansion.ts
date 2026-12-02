import { useLayoutEffect, useRef } from 'react';

interface ShownCanvasDocument {
  appSessionId: string | null;
  designSystemId: string | null;
}

// The transition is read from the last committed document, not render-local
// state: an interrupted or restarted render must not consume the opening.
export function useCanvasDocumentExpansion(
  shownDocument: ShownCanvasDocument,
  productMode: string,
  expand: (appSessionId: string) => void,
): void {
  const committedDocumentRef = useRef(shownDocument);
  useLayoutEffect(() => {
    const previous = committedDocumentRef.current;
    const appSessionId = shownDocument.appSessionId;
    const opened =
      previous.appSessionId === appSessionId &&
      previous.designSystemId !== shownDocument.designSystemId &&
      appSessionId !== null &&
      shownDocument.designSystemId !== null;
    committedDocumentRef.current = shownDocument;
    if (opened && productMode !== 'design') expand(appSessionId);
  }, [expand, productMode, shownDocument]);
}

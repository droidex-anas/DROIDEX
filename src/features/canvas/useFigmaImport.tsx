// The board's Import from Figma card: where it opens, the board a frame lands
// on, and the card itself while it is open. A frame link pasted on the board
// imports straight away when Figma is connected, and opens the card when not.

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { CanvasFrame } from '@droidex/protocol';
import { FigmaImportPopover, type FigmaImportRequest } from './FigmaImportPopover';
import { figmaConnected, importPastedLink } from './figmaImportRun';
import { boardTarget } from './useBoardPaste';

export function useFigmaImport(
  boardArea: RefObject<HTMLElement | null>,
  /** The board can take new frames, so the toolbar and the empty canvas offer the import. */
  offered: boolean,
  target: {
    appSessionId: string;
    canvasId: string;
    beside: CanvasFrame | undefined;
    focusFrame: (designId: string) => void;
  },
) {
  const [request, setRequest] = useState<FigmaImportRequest | null>(null);
  // An import outlives its card, but not the board's canvas.
  const liveCanvas = useRef<string | null>(target.canvasId);
  useEffect(() => {
    liveCanvas.current = target.canvasId;
    return () => {
      liveCanvas.current = null;
    };
  }, [target.canvasId]);

  // The card hangs from the toolbar's tool or the empty canvas's card; failing
  // both, it opens near the board's top left.
  const open = (link: string, refused = false) => {
    const area = boardArea.current;
    const anchor = area?.querySelector<HTMLElement>(
      '[data-figma-import], button[aria-label="Import from Figma"]',
    );
    const corner = area?.getBoundingClientRect();
    setRequest({
      link,
      refused,
      anchor: anchor ?? null,
      point: corner ? { x: corner.left + 56, y: corner.top + 16 } : undefined,
    });
  };

  const board = () => boardTarget(target, () => liveCanvas.current === target.canvasId);

  // With no token, or one Figma refuses, the card opens on its connect step.
  const paste = async (link: string) => {
    const imported =
      (await figmaConnected().catch(() => false)) && (await importPastedLink(link, board()));
    if (!imported) open(link, true);
  };

  const popover = request && (
    <FigmaImportPopover
      request={request}
      board={board}
      onClose={() => {
        setRequest(null);
      }}
    />
  );
  // Stable, so the board's memoised controls keep their props.
  const openRef = useRef(open);
  openRef.current = open;
  const startImport = useCallback(() => {
    openRef.current('');
  }, []);
  const start = offered ? startImport : undefined;
  return { target, paste, start, popover };
}

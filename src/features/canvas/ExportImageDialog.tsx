// Export image: the selected frame's revision on show, saved where the user
// chooses as a PNG at 1x, 2x or 3x, or as an SVG when the design is a single
// root `<svg>`. Main captures and writes the bytes; this only asks for them.

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { SegmentedControl, type Segment } from '../../components/ui/SegmentedControl';
import { toast } from '../../lib/toast';
import {
  CanvasImageError,
  exportCanvasImage,
  exportCanvasSvg,
  onCanvasPreviewShown,
  readCanvasVector,
} from './captureCanvasImage';
import { Labelled } from './ElementPanelRows';
import type { RevisionRef } from '@droidex/protocol';

type Scale = 1 | 2 | 3;
type Format = 'png' | 'svg';

const SCALES: Segment<Scale>[] = [
  { value: 1, label: '1x' },
  { value: 2, label: '2x' },
  { value: 3, label: '3x' },
];
const FORMATS: Segment<Format>[] = [
  { value: 'png', label: 'PNG' },
  { value: 'svg', label: 'SVG' },
];

export function ExportImageDialog({
  canvasId,
  revision,
  frameName,
  width,
  height,
  onClose,
}: {
  canvasId: string;
  revision: RevisionRef;
  frameName: string;
  /** The frame's size in CSS pixels, which 1x keeps. */
  width: number;
  height: number;
  onClose: () => void;
}) {
  const [scale, setScale] = useState<Scale>(2);
  const [format, setFormat] = useState<Format>('png');
  const [isVector, setIsVector] = useState(false);
  const [pending, setPending] = useState(false);
  const exportRef = useRef<HTMLButtonElement>(null);
  const ended = useRef<AbortSignal | null>(null);

  // The dialog can open before the preview is ready, or outlive a reload of it.
  useEffect(() => {
    let current = true;
    let latest = 0;
    const read = () => {
      const asked = ++latest;
      void readCanvasVector(canvasId, revision).then((vector) => {
        if (current && asked === latest) setIsVector(vector !== null && 'svg' in vector);
      });
    };
    read();
    const stopListening = onCanvasPreviewShown(canvasId, revision, read);
    return () => {
      current = false;
      stopListening();
    };
  }, [canvasId, revision]);

  useEffect(() => {
    const controller = new AbortController();
    ended.current = controller.signal;
    return () => {
      controller.abort();
    };
  }, []);

  const asSvg = isVector && format === 'svg';
  const run = async () => {
    const closed = ended.current;
    if (pending || closed === null) return;
    setPending(true);
    try {
      const saved = asSvg
        ? await exportCanvasSvg(canvasId, revision, frameName)
        : await exportCanvasImage(canvasId, revision, frameName, scale, closed);
      if (closed.aborted) return;
      if (saved) {
        toast.success(`Exported “${frameName}”.`);
        onClose();
        return;
      }
    } catch (failure) {
      if (closed.aborted) return;
      toast.error(
        failure instanceof CanvasImageError ? failure.message : 'This image could not be exported.',
      );
    }
    setPending(false);
  };

  return (
    <Dialog onClose={onClose} dismissible={!pending} initialFocusRef={exportRef}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
        aria-busy={pending}
        className="flex min-h-0 flex-col"
      >
        <DialogTitle>Export image</DialogTitle>
        <p className={cn('mt-1 text-body text-secondary', !asSvg && 'tabular-nums')}>
          {asSvg
            ? 'Saves the design as an SVG that keeps its shapes sharp at any size.'
            : `Saves the design as a ${String(width * scale)} × ${String(height * scale)} px PNG.`}
        </p>
        <DialogBody className="flex flex-col gap-3">
          {isVector && (
            <Labelled label="Format">
              <SegmentedControl
                fill
                label="Format"
                options={FORMATS}
                value={format}
                disabled={pending}
                onChange={setFormat}
              />
            </Labelled>
          )}
          {!asSvg && (
            <Labelled label="Scale">
              <SegmentedControl
                fill
                label="Scale"
                options={SCALES}
                value={scale}
                disabled={pending}
                onChange={setScale}
              />
            </Labelled>
          )}
        </DialogBody>
        <DialogActions>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            ref={exportRef}
            type="submit"
            variant="primary"
            loading={pending}
            disabled={pending}
          >
            Export…
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

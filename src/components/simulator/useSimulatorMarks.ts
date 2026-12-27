import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type {
  BrowserBox,
  DesignSelectionScreenshot,
  DesignStrokePoint,
  SimulatorElement,
  SimulatorReference,
  SimulatorState,
} from '@droidex/protocol';
import { useDocumentVisible } from '../../hooks/useDocumentVisible';
import { addDesignReference } from '../../lib/commands';
import { ipcErrorMessage } from '../../lib/ipcError';
import { simulatorApi } from '../../lib/simulator';
import { toast } from '../../lib/toast';
import type { MarkEvent } from '../browser/DesignQuickPrompt';
import {
  addDesignMark,
  designMarkColor,
  designMarks,
  dropDesignMarks,
  useDesignMarks,
} from '../browser/designMarks';

export type MarkMode = 'off' | 'mark' | 'draw';

/** What was picked: an element, or else an area or a sketch. In the app's points. */
export interface Pick {
  box: BrowserBox;
  element?: SimulatorElement;
  strokes?: DesignStrokePoint[][];
}

const READ_AGAIN_MS = 1_000;
const CROP_MARGIN = 24;

const sameBox = (a: BrowserBox, b: BrowserBox) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

// Refs are new with each read, which must not take the user's choice of element away.
const isSameScreen = (a: SimulatorElement[], b: SimulatorElement[]) =>
  JSON.stringify(a.map((element) => ({ ...element, ref: '' }))) ===
  JSON.stringify(b.map((element) => ({ ...element, ref: '' })));

/** The marked element as the screen now has it. Among several alike, only one that has not moved. */
function findElement(
  { element, source, anchor }: SimulatorReference,
  elements: SimulatorElement[],
): SimulatorElement | undefined {
  if (!element) return undefined;
  const alike = elements.filter(
    (candidate) =>
      candidate.role === element.role &&
      candidate.identifier === element.identifier &&
      (candidate.label === element.label ||
        (source !== undefined &&
          candidate.source?.file === source.file &&
          candidate.source.line === source.line)),
  );
  return alike.length === 1 ? alike[0] : alike.find(({ box }) => sameBox(box, anchor.box));
}

/** The marks on a chat's simulator, and the elements that can be marked while `mode` is on. */
export function useSimulatorMarks(
  state: SimulatorState,
  mode: MarkMode,
  canvasRef: RefObject<HTMLCanvasElement | null>,
) {
  const { appSessionId, device, screen } = state;
  const isVisible = useDocumentVisible();
  const isOn = mode !== 'off' && state.phase === 'live' && isVisible;
  const [elements, setElements] = useState<SimulatorElement[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const all = useDesignMarks(appSessionId);
  const listeners = useRef(new Set<(event: MarkEvent) => void>());

  const subscribe = useCallback((listener: (event: MarkEvent) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  // Nothing says when the screen has settled, so it is read again for as long as marking is on.
  const turn = screen?.turn;
  useEffect(() => {
    setElements(null);
    setProblem(null);
    if (!isOn) return;
    let isCurrent = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const found = await simulatorApi()?.read(appSessionId);
        if (!isCurrent || !found) return;
        setElements((shown) => (shown && isSameScreen(shown, found) ? shown : found));
        setProblem(null);
      } catch (error) {
        if (!isCurrent) return;
        setProblem(ipcErrorMessage(error));
      }
      timer = setTimeout(() => void read(), READ_AGAIN_MS);
    };
    void read();
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [appSessionId, device?.udid, isOn, turn]);

  const udid = device?.udid;
  const lastUdid = useRef(udid);
  useEffect(() => {
    if (lastUdid.current && lastUdid.current !== udid) dropDesignMarks(appSessionId, 'simulator');
    lastUdid.current = udid;
  }, [appSessionId, udid]);

  // Where each mark is now. An area has no element to follow, so it stays where it was made.
  const outlines = useMemo(
    () =>
      all.flatMap((reference) => {
        if (reference.kind !== 'simulator') return [];
        const box =
          reference.element && elements
            ? (findElement(reference, elements)?.box ?? null)
            : reference.anchor.box;
        const { id, mark: number = 0 } = reference.anchor;
        return [{ id, number, box, reference }];
      }),
    [all, elements],
  );
  useEffect(() => {
    for (const listener of listeners.current) listener({ type: 'boxes', boxes: outlines });
  }, [outlines]);

  /** Says whether the mark was made. */
  const pick = async ({ box, element, strokes }: Pick): Promise<boolean> => {
    if (!device || !screen || !canvasRef.current) return false;
    // Taken before anything is awaited, so that it shows what the user saw.
    const screenshot = cropOf(canvasRef.current, screen, box, strokes);
    try {
      const app = await simulatorApi()?.app(appSessionId);
      if (!app) {
        toast.error('Open an app in the simulator to mark it.');
        return false;
      }
      if (lastUdid.current !== device.udid) return false;
      const again =
        element &&
        outlines.find((mark) => mark.reference.element && mark.box && sameBox(mark.box, box));
      const id = again?.id ?? `simulator-${crypto.randomUUID().slice(0, 8)}`;
      const label = element
        ? (element.label ?? element.identifier ?? element.role)
        : strokes
          ? 'Sketch'
          : 'Area';
      const reference: SimulatorReference = {
        kind: 'simulator',
        id: `${id}-${crypto.randomUUID().slice(0, 8)}`,
        anchor: {
          id,
          kind: element ? 'element' : 'region',
          label,
          box,
          ...(element && { role: element.role, name: label }),
          ...(strokes && { strokes }),
        },
        device: { name: device.name, runtime: device.runtime },
        app: { name: app.name, bundleId: app.bundleId },
        screen: { width: screen.width, height: screen.height },
        ...(element && {
          element: {
            role: element.role,
            label: element.label,
            value: element.value,
            identifier: element.identifier,
          },
          source: element.source,
        }),
        candidates: [],
        screenshot,
        createdAt: new Date().toISOString(),
      };
      stage(appSessionId, reference);
      void addSource(appSessionId, reference, element);
      for (const listener of listeners.current)
        listener({ type: 'select', id, box, sketch: strokes !== undefined });
      return true;
    } catch (error) {
      toast.error(ipcErrorMessage(error));
      return false;
    }
  };

  return { elements, problem, outlines, marks: all, subscribe, pick };
}

/** Fills in what else is known of the code behind a mark, which was made without waiting for it. */
async function addSource(
  appSessionId: string,
  { id, anchor }: SimulatorReference,
  element: SimulatorElement | undefined,
): Promise<void> {
  try {
    const found = await simulatorApi()?.sourceOf(appSessionId, { box: anchor.box, element });
    const mark = designMarks(appSessionId).find((candidate) => candidate.id === id);
    if (!found || mark?.kind !== 'simulator') return;
    // An element came with the source of the screen the user saw. Another one now is of a later screen.
    const isSame =
      mark.source?.file === found.source?.file && mark.source?.line === found.source?.line;
    if (!element || isSame) stage(appSessionId, { ...mark, ...found });
  } catch (error) {
    console.error('Could not tell which code a mark on the simulator is from.', error);
  }
}

function stage(appSessionId: string, reference: SimulatorReference): void {
  addDesignReference(appSessionId, addDesignMark(appSessionId, reference));
}

/** The part of the picture around a mark, turned as the user sees it, with the mark drawn in. */
function cropOf(
  picture: HTMLCanvasElement,
  screen: NonNullable<SimulatorState['screen']>,
  box: BrowserBox,
  strokes: DesignStrokePoint[][] | undefined,
): DesignSelectionScreenshot | undefined {
  const x = Math.max(0, box.x - CROP_MARGIN);
  const y = Math.max(0, box.y - CROP_MARGIN);
  const width = Math.min(screen.width, box.x + box.width + CROP_MARGIN) - x;
  const height = Math.min(screen.height, box.y + box.height + CROP_MARGIN) - y;
  const isSideways = screen.turn === 90 || screen.turn === 270;
  const scale = (isSideways ? picture.height : picture.width) / screen.width;
  const crop = document.createElement('canvas');
  crop.width = Math.round(width * scale);
  crop.height = Math.round(height * scale);
  const context = crop.getContext('2d');
  if (!context || crop.width < 1 || crop.height < 1) return undefined;
  context.scale(scale, scale);
  context.translate(-x, -y);
  context.save();
  context.translate(screen.width / 2, screen.height / 2);
  context.rotate((screen.turn * Math.PI) / 180);
  const across = isSideways ? screen.height : screen.width;
  const down = isSideways ? screen.width : screen.height;
  context.drawImage(picture, -across / 2, -down / 2, across, down);
  context.restore();
  context.strokeStyle = designMarkColor();
  context.lineWidth = 2;
  if (strokes)
    for (const stroke of strokes) {
      context.beginPath();
      for (const point of stroke) context.lineTo(point.x, point.y);
      context.stroke();
    }
  else context.strokeRect(box.x, box.y, box.width, box.height);
  return {
    base64: crop.toDataURL('image/png').split(',')[1],
    box: { x, y, width, height },
  };
}

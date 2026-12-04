// One SwiftUI frame's live preview: the simulator's stream painted on a
// canvas element, with the board's pointer and keyboard input forwarded to
// the device as touches and typing. Unlike a web preview there is no guest
// and no artifact: the sidecar's relay carries frames out and input in, and
// mounting this component asks the sidecar to make the frame live.

import { useEffect, useRef, useState } from 'react';
import { canvasClient } from './canvasClient';
import type { CanvasFrame } from '@droidex/protocol';

/** Asks the sidecar to boot the frame's device and load its current revision. */
async function presentNativeFrame(canvasId: string, designId: string): Promise<void> {
  try {
    await canvasClient.presentNativeFrame(canvasId, designId);
  } catch {
    // A device that cannot come up leaves the stream dark, which the frame reads as building.
  }
}

async function nativeStreamPort(): Promise<number | null> {
  try {
    return await canvasClient.nativeStreamPort();
  } catch {
    return null;
  }
}

export function NativeDevicePreview({ canvasId, frame }: { canvasId: string; frame: CanvasFrame }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const udid = frame.device?.udid;
  const revisionId = frame.revisionId;
  const buildStatus = frame.build.status;
  const generation = frame.build.generation;

  // Present again whenever a new revision's build settles, so the host picks it up.
  useEffect(() => {
    void presentNativeFrame(canvasId, frame.designId);
  }, [canvasId, frame.designId, revisionId, buildStatus, generation]);

  useEffect(() => {
    if (!udid) return;
    let socket: WebSocket | null = null;
    let closed = false;
    let streaming = false;
    let screenRect: {
      x: number;
      y: number;
      width: number;
      height: number;
      pointsWide: number;
      pointsHigh: number;
    } | null = null;

    const connect = async () => {
      const port = await nativeStreamPort();
      if (closed || port === null) return;
      socket = new WebSocket(`ws://127.0.0.1:${String(port)}/view/${udid}`);
      socket.binaryType = 'arraybuffer';
      socket.onmessage = (event) => {
        if (!(event.data instanceof ArrayBuffer)) return;
        const view = new DataView(event.data);
        const width = view.getUint16(0);
        const height = view.getUint16(2);
        // The screen rect inside the image and the logical screen in points
        // convert a viewer click into the touch coordinates the host expects.
        screenRect = {
          x: view.getUint16(4),
          y: view.getUint16(6),
          width: view.getUint16(8),
          height: view.getUint16(10),
          pointsWide: view.getUint16(12),
          pointsHigh: view.getUint16(14),
        };
        const canvas = canvasRef.current;
        if (!canvas) return;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const jpeg = event.data.slice(16);
        void createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' })).then((bitmap) => {
          const context = canvas.getContext('2d');
          context?.drawImage(bitmap, 0, 0);
          bitmap.close();
          if (!streaming) {
            streaming = true;
            setReady(true);
          }
        });
      };
      socket.onclose = () => {
        if (!closed) window.setTimeout(() => void connect(), 1000);
      };
    };
    void connect();

    const send = (message: object) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };

    const canvas = canvasRef.current;
    let touching = false;
    // Video arrives as the device body with the screen inside it; a press is
    // a touch only when it lands on the screen, and its coordinates are the
    // position within that screen in points.
    const point = (event: PointerEvent): { x: number; y: number } | null => {
      const rect = canvas?.getBoundingClientRect();
      if (!rect || !canvas || !screenRect) return null;
      const imageX = ((event.clientX - rect.left) / rect.width) * canvas.width;
      const imageY = ((event.clientY - rect.top) / rect.height) * canvas.height;
      const withinX = (imageX - screenRect.x) / screenRect.width;
      const withinY = (imageY - screenRect.y) / screenRect.height;
      if (withinX < 0 || withinX > 1 || withinY < 0 || withinY > 1) return null;
      return { x: withinX * screenRect.pointsWide, y: withinY * screenRect.pointsHigh };
    };
    const onDown = (event: PointerEvent) => {
      const p = point(event);
      if (!p) return;
      touching = true;
      canvas?.setPointerCapture(event.pointerId);
      send({ type: 'down', id: 1, x: p.x, y: p.y });
    };
    const onMove = (event: PointerEvent) => {
      if (!touching) return;
      const p = point(event);
      if (!p) return;
      send({ type: 'move', id: 1, x: p.x, y: p.y });
    };
    const onUp = (event: PointerEvent) => {
      if (!touching) return;
      touching = false;
      const p = point(event);
      if (!p) return;
      send({ type: 'up', id: 1, x: p.x, y: p.y });
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Backspace') {
        send({ type: 'deleteBackward' });
        event.preventDefault();
      } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey) {
        send({ type: 'text', text: event.key });
        event.preventDefault();
      }
    };
    canvas?.addEventListener('pointerdown', onDown);
    canvas?.addEventListener('pointermove', onMove);
    canvas?.addEventListener('pointerup', onUp);
    window.addEventListener('keydown', onKey);

    return () => {
      closed = true;
      socket?.close();
      canvas?.removeEventListener('pointerdown', onDown);
      canvas?.removeEventListener('pointermove', onMove);
      canvas?.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKey);
    };
  }, [udid]);

  // The bezel is drawn by the canvas because there is nothing realer to
  // stream: the simulator sends only its screen pixels. What can be honest is
  // accuracy — the titanium body's thickness and corner radius, the side
  // buttons, and the Dynamic Island match the device the stream comes from,
  // so the frame reads as that iPhone rather than a prop.
  // No drawn bezel: the video is the real simulator window — the device's
  // titanium body, buttons, and Dynamic Island exactly as Simulator.app
  // renders them — with only the macOS titlebar cropped away.
  return (
    <canvas
      ref={canvasRef}
      className="canvas-native-device"
      style={{
        width: '100%',
        height: '100%',
        display: 'block',
        touchAction: 'none',
        objectFit: 'contain',
        opacity: ready ? 1 : 0.4,
      }}
    />
  );
}

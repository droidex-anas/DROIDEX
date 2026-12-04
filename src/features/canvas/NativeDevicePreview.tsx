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
        const canvas = canvasRef.current;
        if (!canvas) return;
        if (canvas.width !== width) canvas.width = width;
        if (canvas.height !== height) canvas.height = height;
        const jpeg = event.data.slice(4);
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
    const point = (event: PointerEvent) => {
      const rect = canvas?.getBoundingClientRect();
      if (!rect || !canvas) return { x: 0, y: 0 };
      return {
        x: ((event.clientX - rect.left) / rect.width) * canvas.width,
        y: ((event.clientY - rect.top) / rect.height) * canvas.height,
      };
    };
    const onDown = (event: PointerEvent) => {
      touching = true;
      canvas?.setPointerCapture(event.pointerId);
      const p = point(event);
      send({ type: 'down', id: 1, x: p.x, y: p.y });
    };
    const onMove = (event: PointerEvent) => {
      if (!touching) return;
      const p = point(event);
      send({ type: 'move', id: 1, x: p.x, y: p.y });
    };
    const onUp = (event: PointerEvent) => {
      if (!touching) return;
      touching = false;
      const p = point(event);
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
  // stream: Simulator.app renders no device body, only the screen. What can be
  // honest is accuracy — the proportions below are the device's own: the edge
  // is the physical bezel width, the corner radius and island match the screen
  // the stream shows, so the frame reads as that iPhone rather than a prop.
  return (
    <div
      className="canvas-native-device"
      style={{
        width: '100%',
        height: '100%',
        boxSizing: 'border-box',
        padding: '1.2%',
        background: 'linear-gradient(145deg, #3a3a3e 0%, #151517 30%, #2c2c30 85%, #48484e 100%)',
        borderRadius: '12% / 5.5%',
        boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.08), 0 2px 12px rgba(0,0,0,0.35)',
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          borderRadius: '10.5% / 4.8%',
          overflow: 'hidden',
          background: '#000',
        }}
      >
        <canvas
          ref={canvasRef}
          className="canvas-native-screen"
          style={{
            width: '100%',
            height: '100%',
            display: 'block',
            touchAction: 'none',
            background: '#000',
            opacity: ready ? 1 : 0.4,
          }}
        />
        {/* The Dynamic Island sits over the status area exactly where the
            hardware cuts into this screen; the stream's own status bar keeps
            drawing the time and icons either side of it. */}
        <div
          style={{
            position: 'absolute',
            top: '1.3%',
            left: '50%',
            transform: 'translateX(-50%)',
            width: '31%',
            height: '4.2%',
            borderRadius: '100vw',
            background: '#000',
            pointerEvents: 'none',
          }}
        />
      </div>
    </div>
  );
}

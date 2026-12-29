import type { SimulatorFrame, SimulatorStream } from './desktopContract';

/**
 * Draws a simulator's screen on a canvas until the returned function is called.
 * `onFirstFrame` runs once there is something to see.
 */
export function playSimulator(
  canvas: HTMLCanvasElement,
  stream: SimulatorStream,
  onFirstFrame: () => void,
): () => void {
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('This window cannot draw the simulator.');
  let decoder: VideoDecoder | undefined;
  let needsKey = true;
  let usesJpeg = false;
  let sequence = 0;
  let lastPicture = 0;
  // Only the newest picture is worth drawing when several arrive in one display frame.
  let next: VideoFrame | ImageBitmap | undefined;
  let paint = 0;
  let hasDrawn = false;
  let isClosed = false;
  // Frames that are done with once the decoder has caught up.
  const behind: (() => void)[] = [];

  const caughtUp = () => {
    for (const done of behind.splice(0)) done();
  };
  const dropDecoder = () => {
    if (decoder && decoder.state !== 'closed') decoder.close();
    decoder = undefined;
    caughtUp();
  };

  const show = (picture: VideoFrame | ImageBitmap) => {
    if (isClosed) {
      picture.close();
      return;
    }
    next?.close();
    next = picture;
    paint ||= requestAnimationFrame(() => {
      paint = 0;
      if (!next) return;
      const width = 'displayWidth' in next ? next.displayWidth : next.width;
      const height = 'displayHeight' in next ? next.displayHeight : next.height;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.drawImage(next, 0, 0);
      next.close();
      next = undefined;
      if (hasDrawn) return;
      hasDrawn = true;
      onFirstFrame();
    });
  };

  const fallBackToJpeg = () => {
    if (usesJpeg || isClosed) return;
    usesJpeg = true;
    dropDecoder();
    stream.useJpeg();
  };

  const configure = (settings: Uint8Array) => {
    dropDecoder();
    needsKey = true;
    try {
      decoder = new VideoDecoder({ output: show, error: fallBackToJpeg });
      decoder.ondequeue = caughtUp;
      decoder.configure({
        // The profile and level are bytes 1 to 3 of the settings themselves.
        codec: `avc1.${[...settings.slice(1, 4)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`,
        description: settings,
        optimizeForLatency: true,
      });
    } catch {
      fallBackToJpeg();
    }
  };

  const decode = ({ kind, data }: SimulatorFrame): Promise<void> | undefined => {
    if (!decoder || (needsKey && kind !== 'key')) return undefined;
    needsKey = false;
    try {
      decoder.decode(
        new EncodedVideoChunk({
          type: kind === 'key' ? 'key' : 'delta',
          timestamp: (sequence += 1),
          data,
        }),
      );
    } catch {
      fallBackToJpeg();
      return undefined;
    }
    if (decoder.decodeQueueSize === 0) return undefined;
    return new Promise((resolve) => behind.push(resolve));
  };

  const drawJpeg = async (data: Uint8Array) => {
    const order = (sequence += 1);
    const picture = await createImageBitmap(new Blob([new Uint8Array(data)])).catch(() => null);
    // Another picture follows a broken one.
    if (!picture) return;
    // A picture decoded late must not cover a newer one.
    if (order < lastPicture) {
      picture.close();
      return;
    }
    lastPicture = order;
    show(picture);
  };

  stream.onFrame((frame) => {
    if (isClosed) return undefined;
    if (frame.kind === 'jpeg') return drawJpeg(frame.data);
    if (usesJpeg) return undefined;
    if (frame.kind !== 'config') return decode(frame);
    configure(frame.data);
    return undefined;
  });

  return () => {
    isClosed = true;
    stream.close();
    cancelAnimationFrame(paint);
    next?.close();
    next = undefined;
    dropDecoder();
  };
}

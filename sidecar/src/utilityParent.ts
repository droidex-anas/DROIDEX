// The desktop app starts the sidecar as an Electron utility process, whose
// private line to main is `process.parentPort` rather than Node's IPC channel.
// Every channel here speaks `process.send` and `process.on('message')`, so
// that line is presented the same way. A sidecar forked by Node, as in tests,
// already has both and is left alone.

interface ParentPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;

if (port && !process.send) {
  port.on('message', (event) => process.emit('message', event.data, undefined));
  process.send = (message: unknown, ...rest: unknown[]) => {
    port.postMessage(message);
    const callback = rest.find((value) => typeof value === 'function');
    (callback as ((error: Error | null) => void) | undefined)?.(null);
    return true;
  };
  Object.defineProperty(process, 'connected', { value: true });
}

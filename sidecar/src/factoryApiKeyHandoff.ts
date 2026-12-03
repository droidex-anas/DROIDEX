const REQUEST = 'factoryApiKey.request';
const RESPONSE = 'factoryApiKey.response';
const API_KEY_HANDOFF_TIMEOUT_MS = 2_000;

// The desktop parent answers on the private process IPC channel. A bare
// sidecar has no such parent and starts with no explicit key, as before.
export function requestFactoryApiKey(): Promise<string | null> {
  const send = process.send?.bind(process);
  if (!send) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (apiKey: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      process.off('message', onMessage);
      process.off('disconnect', disconnected);
      process.off('exit', exited);
      resolve(apiKey);
    };
    const onMessage = (message: unknown) => {
      if (!isResponseMessage(message)) return;
      finish(parseResponse(message));
    };
    const disconnected = () => {
      finish(null);
    };
    const exited = () => {
      finish(null);
    };
    const timeout = setTimeout(() => {
      finish(null);
    }, API_KEY_HANDOFF_TIMEOUT_MS);
    process.on('message', onMessage);
    process.once('disconnect', disconnected);
    process.once('exit', exited);
    try {
      send({ type: REQUEST }, (error) => {
        if (error) finish(null);
      });
    } catch {
      finish(null);
    }
  });
}

function isResponseMessage(message: unknown): message is Record<string, unknown> {
  return (
    message !== null &&
    typeof message === 'object' &&
    (message as Record<string, unknown>).type === RESPONSE
  );
}

function parseResponse(message: Record<string, unknown>): string | null {
  if (typeof message.apiKey === 'string' && message.apiKey !== '') return message.apiKey;
  return null;
}

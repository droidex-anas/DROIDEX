const { simulatorEngine } = require('./appPaths.cjs');

// Its answer to being asked to stop is to lift a finger that is still down.
const STOP_MS = 1000;

// Counts on from engine to engine, so that a ref from an older one never means
// something else on a newer one.
let nextRef = 1;

/**
 * Starts a process that shows and drives one simulator (electron/simulator/).
 * `onExit` runs once when it ends without having been stopped, before anything
 * that was waiting for it is told.
 */
function createSimulatorEngine({ udid, onScreen, onInput, onExit }) {
  const { utilityProcess } = require('electron');
  const child = utilityProcess.fork(simulatorEngine(), [udid, String(nextRef)], {
    serviceName: 'DROIDEX Simulator',
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const calls = new Map();
  let lastCall = 0;
  let isStopping = false;
  let hasExited = false;
  const ready = Promise.withResolvers();
  // Whoever waits for it hears of a failure; nobody has to.
  ready.promise.catch(() => {});
  const exited = Promise.withResolvers();

  child.on('message', ({ event, id, result, error, screen, input }) => {
    if (event === 'ready') ready.resolve();
    if (event === 'screen') onScreen(screen);
    if (event === 'input') onInput(input);
    if (event !== 'answer') return;
    const call = calls.get(id);
    calls.delete(id);
    if (error) call.reject(Object.assign(new Error(error.message), { code: error.code }));
    else call.resolve(result);
  });
  child.once('exit', () => {
    hasExited = true;
    if (!isStopping) onExit();
    const error = new Error('The connection to the simulator was lost.');
    ready.reject(error);
    for (const { reject } of calls.values()) reject(error);
    calls.clear();
    exited.resolve();
  });

  function call(method, argument, ports) {
    if (isStopping || hasExited)
      return Promise.reject(new Error('The connection to the simulator was lost.'));
    lastCall += 1;
    const answer = Promise.withResolvers();
    calls.set(lastCall, answer);
    child.postMessage({ id: lastCall, method, argument }, ports);
    return answer.promise;
  }

  return {
    ready: ready.promise,
    /** Resolves when the pane has stopped watching. */
    stream: (port) => call('stream', undefined, [port]),
    /** Rejects when it did not reach the device. */
    input: (event) => call('input', event),
    restoreInput: () => call('restoreInput'),
    async elements(options) {
      const found = await call('elements', options);
      nextRef = Math.max(nextRef, found.nextRef);
      return found.elements;
    },
    /** The id of the app on the screen, or none on the home screen. */
    appInFront: () => call('appInFront'),
    screenshot: () => call('screenshot'),
    stop() {
      if (!isStopping && !hasExited) {
        isStopping = true;
        child.postMessage({ method: 'stop' });
        setTimeout(() => child.kill(), STOP_MS).unref();
      }
      return exited.promise;
    },
  };
}

module.exports = { createSimulatorEngine };

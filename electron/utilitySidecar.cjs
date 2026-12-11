const { EventEmitter } = require('node:events');

// The sidecar runs as an Electron utility process: packaged builds turn off
// ELECTRON_RUN_AS_NODE, so the app's own binary can never be started as a
// plain Node runtime (which would hold the app's Keychain identity). This
// presents that process with the few child-process members the supervisor
// and its channels use: stdout/stderr, send/message, kill, exit.
function forkUtilitySidecar(entryPath, { cwd, env }) {
  const { utilityProcess } = require('electron');
  const child = utilityProcess.fork(entryPath, [], {
    cwd,
    env,
    stdio: 'pipe',
    serviceName: 'DROIDEX Sidecar',
  });
  const sidecar = new EventEmitter();
  sidecar.stdout = child.stdout;
  sidecar.stderr = child.stderr;
  sidecar.exitCode = null;
  sidecar.signalCode = null;
  sidecar.killed = false;
  sidecar.connected = true;

  sidecar.send = (message, callback) => {
    if (!sidecar.connected) throw new Error('The sidecar has exited.');
    child.postMessage(message);
    callback?.(null);
    return true;
  };
  sidecar.kill = (signal) => {
    if (sidecar.exitCode !== null) return false;
    sidecar.killed = true;
    if (signal === 'SIGKILL' && child.pid) {
      process.kill(child.pid, 'SIGKILL');
      return true;
    }
    return child.kill();
  };

  child.on('message', (message) => sidecar.emit('message', message));
  // Electron's report is the crash's own diagnostics; it goes with the error.
  child.on('error', (type, location, report) => {
    sidecar.emit(
      'error',
      new Error(report ? `${type} at ${location}\n${report}` : `${type} at ${location}`),
    );
  });
  child.once('exit', (code) => {
    sidecar.exitCode = code;
    sidecar.connected = false;
    sidecar.emit('disconnect');
    sidecar.emit('exit', code, null);
  });
  return sidecar;
}

module.exports = { forkUtilitySidecar };

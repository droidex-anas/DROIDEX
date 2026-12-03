const path = require('node:path');
const { createElectronStub, installElectronStub } = require('./mainBootEval.cjs');

function writeToClosedPipes() {
  let count = 0;
  const write = () => {
    count += 1;
    console.error('closed stderr probe', count);
    process.stdout.write(`closed stdout probe ${count}\n`);
    if (count < 8) {
      setImmediate(write);
      return;
    }

    // Pipe writes fail asynchronously; several event-loop turns let every queued
    // write either surface its error or finish before the probe exits.
    let yields = 0;
    const finish = () => {
      yields += 1;
      if (yields < 8) setImmediate(finish);
      else process.exit(0);
    };
    finish();
  };
  write();
}

function evaluateMainForStdioProbe() {
  const userData = process.argv[2];
  if (!userData || !path.isAbsolute(userData)) {
    throw new Error('The stdio probe requires an absolute user-data directory.');
  }
  process.env.DROIDEX_USER_DATA_DIR = userData;
  delete process.env.SENTRY_DSN;
  delete process.env.ELECTRON_START_URL;
  delete process.env.SIDECAR_ENTRY;

  const electron = createElectronStub({
    appRoot: path.resolve(__dirname, '..'),
    userData,
    version: 'stdio-probe',
  });
  installElectronStub(electron, path.join(userData, 'resources'));
  require('./main.cjs');
  process.stdin.once('data', writeToClosedPipes);
  process.stdin.resume();
}

if (require.main === module) {
  try {
    evaluateMainForStdioProbe();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}

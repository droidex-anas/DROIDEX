const { execFile } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { readModules } = require('./simulatorModules.cjs');
const { readCode } = require('./simulatorSource.cjs');

// The packaged app keeps them outside of its archive, where they can be run.
const TOOLS = path
  .join(__dirname, 'dist/simulator-trace')
  .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

/**
 * Writes copies of an app's Swift files that report which line each view comes
 * from. A build with `flags` uses them in place of the files, which stay as they
 * are, and `code` says what the reports are about. Nothing is kept in `folder`,
 * the project's own.
 */
async function traceApp({ derivedData, copies, app, folder, signal }) {
  const modules = await readModules(derivedData, app, folder);
  const tracer = promisify(execFile)(path.join(TOOLS, 'simulator-trace'), [copies], { signal });
  tracer.child.stdin.on('error', () => {}); // It ended early, and says why itself.
  tracer.child.stdin.end(JSON.stringify(modules));
  const { stdout } = await tracer;
  const sites = JSON.parse(await fs.readFile(path.join(copies, 'sites.json'), 'utf8'));
  // macOS asks the user before an app may read something in Documents, say, where
  // DROIDEX itself can be. An app may still be using the one from the last build.
  const listener = path.join(copies, 'listener.dylib');
  await fs.rm(listener, { force: true });
  await fs.copyFile(path.join(TOOLS, 'listener.dylib'), listener);
  return { flags: stdout.trim(), code: { ...readCode(sites), listener } };
}

/** What an app that was built with this `code` has to be launched with to connect. */
const traceEnvironment = (code, { port, token }) => ({
  DYLD_INSERT_LIBRARIES: code.listener,
  DROIDEX_TRACE_PORT: String(port),
  DROIDEX_TRACE_TOKEN: token,
});

module.exports = { traceApp, traceEnvironment };

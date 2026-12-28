const { execFile } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const CHROME_FOLDER = '/Library/Developer/DeviceKit/Chrome';

const execute = promisify(execFile);
const drawn = new Map();

/**
 * What a kind of device looks like around its screen, one for each screen it
 * has. It is Xcode's own artwork, read from the user's Mac, and each kind is
 * drawn once.
 */
function simulatorBodies(bundlePath) {
  if (!drawn.has(bundlePath)) {
    const bodies = drawBodies(bundlePath);
    drawn.set(bundlePath, bodies);
    bodies.catch(() => drawn.delete(bundlePath));
  }
  return drawn.get(bundlePath);
}

async function drawBodies(bundlePath) {
  const resources = path.join(bundlePath, 'Contents/Resources');
  const [{ stdout }, script] = await Promise.all([
    execute('/usr/bin/plutil', [
      ...['-convert', 'json', '-o', '-'],
      path.join(resources, 'capabilities.plist'),
    ]),
    // Handed over as text, because osascript cannot read inside the packaged app.
    readFile(path.join(__dirname, 'simulatorBody.jxa.js'), 'utf8'),
  ]);
  const screens = JSON.parse(stdout).capabilities.displays.filter(
    ({ displayType, hasDigitizer, chromeIdentifier }) =>
      displayType === 'integrated' && hasDigitizer && chromeIdentifier,
  );
  return Promise.all(screens.map((screen) => drawBody(screen, resources, script)));
}

async function drawBody(screen, resources, script) {
  const chrome = `${screen.chromeIdentifier.split('.').at(-1)}.devicechrome`;
  // Phones with a Home button have none: their screens are plain rectangles.
  const mask = screen.framebufferMaskIdentifier;
  const { stdout } = await execute(
    '/usr/bin/osascript',
    [
      ...['-l', 'JavaScript', '-e', script],
      path.join(CHROME_FOLDER, chrome, 'Contents/Resources'),
      String(screen.width / screen.scale),
      String(screen.height / screen.scale),
      ...(mask ? [path.join(resources, `${mask}.pdf`)] : []),
    ],
    { maxBuffer: 32 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

module.exports = { simulatorBodies };

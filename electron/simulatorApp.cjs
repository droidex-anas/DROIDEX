const fs = require('node:fs/promises');
const { findLabel, readLabels } = require('./simulatorLabels.cjs');
const { isScreen, listenForApp } = require('./simulatorListener.cjs');
const { describeSource, middleOf, readTracedScreen } = require('./simulatorSource.cjs');
const { traceEnvironment } = require('./simulatorTrace.cjs');

const NOTHING = { candidates: [] };

/**
 * Opens an app that was built from the project in `folder`, and tells which of
 * its lines the views on the screen come from. With the `code` of a traced build
 * it asks the app itself. Where that gives nothing, it looks in the project for
 * the words that an element shows.
 */
async function openSimulatorApp({ launch, folder, code, signal }) {
  const root = await fs.realpath(folder);
  const connection = code && (await connect(launch, code, signal));
  if (!connection) {
    signal.throwIfAborted();
    await launch();
  }
  let labels;

  /** `find` gives a view of the traced screen for each point. */
  async function trace(points, { width, height }, find) {
    let screen;
    try {
      screen = await connection?.ask(points);
    } catch {
      // The app was closed, or is too busy to answer.
    }
    if (!screen) return undefined;
    if (!isScreen(screen, points, (site) => code.siteOf.has(site))) {
      connection.close();
      return undefined;
    }
    if (!screen.active) return { isInFront: false };
    // It has been turned since.
    if (screen.screen[0] !== width || screen.screen[1] !== height) return undefined;
    const changedFiles = await filesChangedSince(code.changed);
    const views = readTracedScreen(code, screen);
    return {
      isInFront: true,
      found: points.map((point, index) => {
        const view = screen.covered[index] ? undefined : find(views, index);
        return view && describeSource(view, code, { folder: root, changedFiles });
      }),
    };
  }

  async function search(element, elements) {
    labels ??= readLabels(root);
    return findLabel(await labels, element, elements);
  }

  /**
   * Where each of the elements on a screen of this size comes from. `isInFront`
   * tells whether they are this app's, when the app cannot say so itself.
   */
  async function sourcesOf(elements, size, isInFront) {
    const points = elements.map(({ box }) => middleOf(box));
    const traced = await trace(points, size, (views, index) =>
      views.findElement(elements[index].box),
    );
    if (!(traced?.isInFront ?? (await isInFront()))) return elements.map(() => NOTHING);
    return Promise.all(
      elements.map((element, index) => traced?.found[index] ?? search(element, elements)),
    );
  }

  /** The same for one of the elements, or else for what is in the middle of a box. */
  async function sourceOf({ box, element }, elements, size, isInFront) {
    const point = middleOf(box);
    const traced = await trace([point], size, (views) =>
      element ? views.findElement(box) : views.findAt(point),
    );
    if (!(traced?.isInFront ?? (await isInFront()))) return NOTHING;
    return traced?.found[0] ?? (element ? search(element, elements) : NOTHING);
  }

  return {
    isTraced: connection !== undefined,
    sourcesOf,
    sourceOf,
    close: () => connection?.close(),
  };
}

/** Launches a traced app. Resolves with nothing when it did not start or connect. */
async function connect(launch, code, signal) {
  const listener = await listenForApp(signal);
  try {
    await launch(traceEnvironment(code, listener));
  } catch (error) {
    console.error('[simulator] The app was not opened with its trace: %s', error.message);
    listener.stop();
    (await listener.connected)?.close();
    return undefined;
  }
  return listener.connected;
}

async function filesChangedSince(dates) {
  const changed = await Promise.all(
    [...dates].map(async ([file, date]) => {
      const now = await fs.stat(file).catch(() => undefined);
      return now && Math.abs(now.mtimeMs - date) < 1 ? [] : file;
    }),
  );
  return new Set(changed.flat());
}

module.exports = { openSimulatorApp };

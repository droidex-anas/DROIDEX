// Quitting stops every agent, so it asks first while any is mid-turn, and the
// app exits only after the sidecar has written its history and released its
// locks. Leaving that to the orphaned sidecar loses both when the OS ends it.
const IDLE_RECHECK_MS = 30_000;

function installAppQuit({
  app,
  dialog,
  platform,
  sidecar,
  getMainWindow,
  openMainWindow,
  keepsSidecarWithoutWindows,
  hideWindows,
  saveDocuments,
  closeServices,
  logError,
}) {
  let quitting = null;
  let idleRecheck = null;

  app.on('before-quit', (event) => {
    clearTimeout(idleRecheck);
    // Any sidecar process, even one starting or still stopping, may hold history and locks.
    if (!sidecar.snapshot().processAlive && !sidecar.isStopping()) {
      closeServices();
      void sidecar.stop();
      return;
    }
    event.preventDefault();
    quitting ??= quitAfterSidecarStops().finally(() => {
      quitting = null;
    });
  });

  // macOS keeps the app open without windows, so agents still working keep
  // their sidecar until they finish or the user quits.
  app.on('window-all-closed', () => {
    if (platform !== 'darwin') {
      app.quit();
      return;
    }
    clearTimeout(idleRecheck);
    void stopSidecarWhenIdle();
  });

  async function quitAfterSidecarStops() {
    const working = await workingSessionCount();
    if (working !== 0 && !(await confirmQuit(working))) {
      await openMainWindow();
      return;
    }
    hideWindows();
    // The sidecar keeps the Library, so what was just typed goes to it first.
    await saveDocuments();
    // A Dock click while the sidecar stops opens a window that starts a new one.
    do {
      await sidecar.stop();
    } while (sidecar.snapshot().lifecycle !== 'stopped');
    app.quit();
  }

  function needsSidecar() {
    return keepsSidecarWithoutWindows() || Boolean(getMainWindow());
  }

  async function stopSidecarWhenIdle() {
    if (needsSidecar()) return;
    // A quit need not wait for a report wake: the report survives it. Idling out does.
    const working = await workingSessionCount({ includeReportWakes: true });
    if (needsSidecar()) return;
    if (working !== 0) {
      clearTimeout(idleRecheck);
      idleRecheck = setTimeout(() => void stopSidecarWhenIdle(), IDLE_RECHECK_MS);
      idleRecheck.unref?.();
      return;
    }
    await sidecar.stop();
  }

  // Null when the sidecar cannot answer yet; both callers treat that as possibly working.
  async function workingSessionCount(options) {
    try {
      return await sidecar.workingSessionCount(options);
    } catch (error) {
      logError('Could not ask the sidecar which agents are working', error);
      return null;
    }
  }

  async function confirmQuit(working) {
    const options = {
      type: 'warning',
      message: workingMessage(working),
      detail: `Quitting stops them mid-task. Their progress so far is saved, and you can continue them when you open ${app.getName()} again.`,
      buttons: ['Cancel', 'Quit'],
      defaultId: 0,
      cancelId: 0,
    };
    const window = getMainWindow();
    const { response } = window
      ? await dialog.showMessageBox(window, options)
      : await dialog.showMessageBox(options);
    return response === 1;
  }
}

function workingMessage(working) {
  if (working === null) return 'Agents may still be working';
  if (working === 1) return 'An agent is still working';
  return `${working} agents are still working`;
}

module.exports = { installAppQuit };

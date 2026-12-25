// Quitting stops every agent and keeps Bot's reminders from the user, so it
// asks first while an agent is mid-turn or a reminder is still to come, and the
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
    void goOnWithoutWindows();
  });

  async function quitAfterSidecarStops() {
    const left = await workLeft();
    if ((left.working !== 0 || left.reminders) && !(await confirmClosing(left, 'Quit'))) {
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

  // Nothing tells the user of a reminder without a window either.
  async function goOnWithoutWindows() {
    const { reminders } = await workLeft();
    const isAsked = reminders && !getMainWindow();
    if (isAsked && !(await confirmClosing({ working: 0, reminders }, 'Close'))) {
      await openMainWindow();
      return;
    }
    await stopSidecarWhenIdle(isAsked);
  }

  function needsSidecar() {
    return keepsSidecarWithoutWindows() || Boolean(getMainWindow());
  }

  async function stopSidecarWhenIdle(hasAsked) {
    if (needsSidecar()) return;
    // A quit need not wait for a report wake: the report survives it. Idling out does.
    const { working, wakesDue, reminders } = await workLeft();
    if (needsSidecar()) return;
    if (working !== 0 || wakesDue !== 0) {
      clearTimeout(idleRecheck);
      idleRecheck = setTimeout(() => void stopSidecarWhenIdle(hasAsked), IDLE_RECHECK_MS);
      idleRecheck.unref?.();
      return;
    }
    // Set after the last window closed, by a turn that was still going.
    if (reminders && !hasAsked) {
      await goOnWithoutWindows();
      return;
    }
    await sidecar.stop();
  }

  // `working` is null when the sidecar cannot answer yet, which counts as possibly working.
  async function workLeft() {
    try {
      return await sidecar.workLeft();
    } catch (error) {
      logError('Could not ask the sidecar what it still has to do', error);
      return { working: null };
    }
  }

  async function confirmClosing({ working, reminders }, close) {
    const agents =
      working !== 0 &&
      `Quitting stops them mid-task. Their progress so far is saved, and you can continue them when you open ${app.getName()} again.`;
    const options = {
      type: 'warning',
      message: working === 0 ? remindersMessage(reminders) : workingMessage(working),
      detail: [agents, reminders && remindersDetail(reminders, app.getName())]
        .filter(Boolean)
        .join('\n\n'),
      buttons: ['Cancel', close],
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

function remindersMessage({ from, count }) {
  return `${from} still has ${count === 1 ? 'a reminder' : `${count} reminders`} for you`;
}

function remindersDetail({ from, next }, appName) {
  const at = new Date(next);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const isToday = at.toDateString() === new Date().toDateString();
  const day = isToday
    ? 'today'
    : `on ${at.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}`;
  return `${from}’s next reminder is ${day} at ${time}. If ${appName} is closed then, it waits until you open ${appName} again.`;
}

module.exports = { installAppQuit };

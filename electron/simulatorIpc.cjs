const { findXcodeProject } = require('./xcodeProject.cjs');

// On `ipcMain` rather than `desktopIpc`, which a paired phone or browser can
// call too. The simulators are loaded on first use.
function registerSimulatorIpc({ ipcMain, assertRenderer, simulators, builds }) {
  const handle = (channel, handler) =>
    ipcMain.handle(channel, (event, payload) => {
      assertRenderer(event);
      return handler(payload);
    });

  handle('simulator-support', () => simulators().support());
  handle('simulator-has-project', async ({ folder }) => Boolean(await findXcodeProject(folder)));
  handle('simulator-devices', () => simulators().list());
  handle('simulator-bodies', ({ udid }) => simulators().bodies(udid));
  handle('simulator-choices', () => simulators().choices());
  handle('simulator-add', ({ typeId, runtimeId }) => simulators().add({ typeId, runtimeId }));
  handle('simulator-shut-down', ({ udid }) => simulators().shutDown(udid));
  handle('simulator-restart', ({ appSessionId, udid }) => simulators().restart(appSessionId, udid));
  handle('simulator-state', ({ appSessionId }) => simulators().state(appSessionId));
  handle('simulator-attach', async ({ appSessionId, udid, takeOverFrom }) => {
    try {
      return await simulators().attach(appSessionId, udid, { takeOverFrom });
    } catch (error) {
      // An answer rather than a failure: the pane offers to take it over.
      if (error.code === 'in-use') return { inUseBy: error.chat };
      throw error;
    }
  });
  handle('simulator-detach', ({ appSessionId }) => simulators().detach(appSessionId));
  handle('simulator-input', ({ appSessionId, event }) => simulators().input(appSessionId, event));
  handle('simulator-dismiss-note', ({ appSessionId, id }) =>
    simulators().dismissNote(appSessionId, id),
  );
  handle('simulator-restore-input', ({ appSessionId }) => simulators().restoreInput(appSessionId));
  handle('simulator-read', ({ appSessionId }) => simulators().look(appSessionId));
  handle('simulator-source', ({ appSessionId, box, element }) =>
    simulators().sourceOf(appSessionId, { box, element }),
  );
  handle('simulator-app', ({ appSessionId }) => simulators().appInFront(appSessionId));
  handle('simulator-screenshot', ({ appSessionId }) => simulators().screenshot(appSessionId));
  handle('simulator-set-appearance', ({ appSessionId, appearance }) =>
    simulators().setAppearance(appSessionId, appearance),
  );
  handle('simulator-set-text-size', ({ appSessionId, size }) =>
    simulators().setTextSize(appSessionId, size),
  );
  handle('simulator-run', ({ appSessionId, folder, scheme }) =>
    builds().run(appSessionId, { folder, scheme }),
  );
  handle('simulator-cancel-run', ({ appSessionId }) => builds().cancel(appSessionId));

  ipcMain.on('simulator-set-shown', (event, { appSessionId, shown }) => {
    assertRenderer(event);
    simulators().setShown(appSessionId, shown);
  });
  // The frames go straight from the engine to the pane over this port.
  ipcMain.on('simulator-stream', (event, { appSessionId }) => {
    assertRenderer(event);
    // The pane sees the port close, and the chat's state says why.
    simulators()
      .stream(appSessionId, event.ports[0])
      .catch(() => {});
  });
}

module.exports = { registerSimulatorIpc };

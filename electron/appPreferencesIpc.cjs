const { app } = require('electron');
const { setAppIcon } = require('./appIcon.cjs');
const { setApiKey } = require('./apiKeyStore.cjs');
const { getOnboarding, setOnboarding } = require('./onboardingStore.cjs');
const { openExternal } = require('./externalLinks.cjs');
const { getMainWindow, isWindowUsable } = require('./mainWindow.cjs');
const {
  loadHardwareAccelerationPreference,
  saveHardwareAccelerationPreference,
} = require('./hardwareAcceleration.cjs');
const fsp = require('node:fs/promises');

function registerAppPreferencesIpc({
  desktopIpc,
  hardwareAccelerationPreferencePath,
  relaunchApp,
}) {
  desktopIpc.handle('app-version', () => {
    return app.getVersion();
  });
  desktopIpc.handle('set-api-key', ({ key }) => {
    return setApiKey(key);
  });
  desktopIpc.handle('onboarding-get', () => {
    return getOnboarding();
  });
  desktopIpc.handle('onboarding-set', ({ patch }) => {
    return setOnboarding(patch);
  });
  desktopIpc.handle('hardware-acceleration-preference-get', () => {
    return loadHardwareAccelerationPreference({
      filePath: hardwareAccelerationPreferencePath,
      fs: fsp,
    });
  });
  desktopIpc.handle('hardware-acceleration-preference-set', async ({ enabled }) => {
    return saveHardwareAccelerationPreference({
      filePath: hardwareAccelerationPreferencePath,
      enabled,
      fs: fsp,
    });
  });
  desktopIpc.handle('app-relaunch', () => {
    relaunchApp();
  });
  desktopIpc.handle('app-set-icon', (payload) => {
    return setAppIcon(payload?.mode);
  });
  desktopIpc.handle('app-set-ui-scale', ({ scale } = {}, sender) => {
    const window = getMainWindow();
    // A Remote browser shares this API but must not rescale the laptop window.
    if (!isWindowUsable(window) || sender !== window.webContents) return;
    if (typeof scale !== 'number' || !Number.isFinite(scale)) throw new Error('Invalid UI scale');
    window.webContents.setZoomFactor(Math.min(2, Math.max(0.5, scale)));
  });
  desktopIpc.handle('open-external', ({ url }) => {
    return openExternal(url);
  });
}

module.exports = { registerAppPreferencesIpc };

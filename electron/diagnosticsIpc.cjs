const MAX_SCREENSHOT_BYTES = 500_000;
const MIN_SCREENSHOT_WIDTH = 300;

// A large window's picture is made smaller until it fits the size a report may carry.
function fittingPng(image) {
  let { width } = image.getSize();
  let png = image.toPNG();
  while (png.length > MAX_SCREENSHOT_BYTES && width > MIN_SCREENSHOT_WIDTH) {
    width = Math.round(width * 0.75);
    png = image.resize({ width }).toPNG();
  }
  return png.length <= MAX_SCREENSHOT_BYTES ? png : null;
}

function registerDiagnosticsIpc({ desktopIpc, diagnostics }) {
  desktopIpc.handle('feedback-report', async (report, sender) => {
    let screenshotPng = null;
    if (report?.attachments?.screenshot && sender && !sender.isDestroyed()) {
      try {
        const image = await Promise.race([
          sender.capturePage(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('capture timeout')), 3_000)),
        ]);
        if (!image.isEmpty()) screenshotPng = fittingPng(image);
      } catch (error) {
        console.error('[feedback] screenshot capture skipped:', error?.message || error);
      }
    }
    return diagnostics.reportFeedback(report, { screenshotPng });
  });
  desktopIpc.handle('diagnostics-preference-get', () => {
    return diagnostics.automaticDiagnosticsPreference();
  });
  desktopIpc.handle('diagnostics-preference-set', async ({ enabled }) => {
    return diagnostics.setAutomaticDiagnosticsEnabled(enabled);
  });
}

module.exports = { registerDiagnosticsIpc };

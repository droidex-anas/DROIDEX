const { app, ipcMain } = require('electron');
const { randomUUID } = require('node:crypto');
const fsp = require('node:fs/promises');
const path = require('node:path');
const attachments = require('./attachments.cjs');
const {
  CanvasImageImportError,
  canvasImageImportResult,
  pastedSvgDataUrl,
} = require('./canvasImageImport.cjs');
const { FigmaImportError, readFigmaFrame } = require('./figmaImport.cjs');
const { SecretsRefusal } = require('./secretsFile.cjs');
const { readKitImage } = require('./canvasPreviewAssets.cjs');
const {
  createCanvasSourceExport,
  createDesignSystemApp,
  createDesignSystemExport,
} = require('./canvasSourceExport.cjs');
const { kitStoreRoot } = require('./appProtocols.cjs');
const { getMainWindow, assertMainRenderer } = require('./mainWindow.cjs');
const { showOpenDialog } = require('./openDialog.cjs');

function registerCanvasIpc({
  sidecarSupervisor,
  importCanvasImage,
  canvasPreviewHosts,
  saveCanvasImage,
  agentSecrets,
}) {
  const exportHost = (chooserOptions) => ({
    chooseDirectory: () =>
      showOpenDialog(getMainWindow(), { buttonLabel: 'Export here', ...chooserOptions }),
    getBridgeInfo: () => sidecarSupervisor.getBridgeInfo(),
    exportToken: () => sidecarSupervisor.canvasExportToken(),
    fetchRequest: fetch,
  });
  const exportCanvasSource = createCanvasSourceExport(
    exportHost({ title: 'Export Canvas source', properties: ['openDirectory'] }),
  );
  const exportDesignSystem = createDesignSystemExport(
    exportHost({ title: 'Export design system', properties: ['openDirectory', 'createDirectory'] }),
  );
  const createApp = createDesignSystemApp(
    exportHost({
      title: 'New app from design system',
      buttonLabel: 'Create app here',
      properties: ['openDirectory', 'createDirectory'],
    }),
  );
  const pickImage = async (owner) => {
    const result = await showOpenDialog(getMainWindow(), {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return canvasImageImportResult(importCanvasImage, owner, result.filePaths[0]);
  };
  ipcMain.handle('canvas-pick-image', (event, { canvasId }) => {
    assertMainRenderer(event);
    return pickImage({ kind: 'canvas', canvasId });
  });
  ipcMain.handle('canvas-drop-image', (event, { canvasId, filePath }) => {
    assertMainRenderer(event);
    return canvasImageImportResult(importCanvasImage, { kind: 'canvas', canvasId }, filePath);
  });
  ipcMain.handle('canvas-pick-kit-image', (event) => {
    assertMainRenderer(event);
    return pickImage({ kind: 'kit' });
  });
  ipcMain.handle('canvas-drop-kit-image', (event, { filePath }) => {
    assertMainRenderer(event);
    return canvasImageImportResult(importCanvasImage, { kind: 'kit' }, filePath);
  });
  // The document shows kit images from here: up to 10 MiB is too large for the bridge socket.
  ipcMain.handle('canvas-read-kit-image', (event, { assetId }) => {
    assertMainRenderer(event);
    return readKitImage(kitStoreRoot(app), assetId);
  });
  const attachmentsDir = attachments.attachmentStoreDirectory(app.getPath('userData'));
  // The importer reads a path, so pasted SVG markup passes through the
  // attachment store as a draft object that discard removes immediately after import.
  ipcMain.handle('canvas-paste-svg', (event, { canvasId, svg }) => {
    assertMainRenderer(event);
    const importPasted = async (owner) => {
      const dataUrl = pastedSvgDataUrl(svg);
      const filePath = await attachments.saveFile(attachmentsDir, { name: 'pasted.svg', dataUrl });
      try {
        return await importCanvasImage(owner, filePath);
      } finally {
        await attachments.discard(attachmentsDir, filePath).catch(() => {});
      }
    };
    return canvasImageImportResult(importPasted, { kind: 'canvas', canvasId }, null);
  });
  // Main holds the Figma token in the secrets vault, so it reads the frame and imports its pictures
  // into the canvas; the renderer gets the reduced frame to seed a frame with.
  ipcMain.handle('canvas-import-figma', async (event, { canvasId, link }) => {
    assertMainRenderer(event);
    let folder = null;
    try {
      folder = await fsp.mkdtemp(path.join(app.getPath('temp'), 'droidex-figma-'));
      const importImage = async (name, bytes) => {
        const filePath = path.join(folder, `${randomUUID()}-${name}`);
        await fsp.writeFile(filePath, bytes);
        return importCanvasImage({ kind: 'canvas', canvasId }, filePath);
      };
      const figma = await readFigmaFrame({
        token: await agentSecrets.valueFor('figma'),
        link,
        importImage,
        fetch,
        signal: AbortSignal.timeout(120_000),
      });
      return { ok: true, figma };
    } catch (error) {
      if (error instanceof FigmaImportError || error instanceof CanvasImageImportError)
        return { ok: false, error: { code: error.code, message: error.message } };
      // A locked or unreadable vault says how to recover.
      if (error instanceof SecretsRefusal)
        return { ok: false, error: { code: 'storage_failed', message: error.message } };
      return {
        ok: false,
        error: {
          code: 'storage_failed',
          message: 'The Figma frame could not be imported. Try again.',
        },
      };
    } finally {
      if (folder) await fsp.rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  });
  // The board asks main to end one preview guest. Main ends it through the
  // `webContents` it attached and refuses an ID it never attached; it never asks
  // the guest for anything (spec §6).
  ipcMain.handle('canvas-preview-terminate', (event, { guestId }) => {
    assertMainRenderer(event);
    return Number.isSafeInteger(guestId) && canvasPreviewHosts.terminate(guestId);
  });
  ipcMain.handle('canvas-preview-bind', (event, { guestId, binding }) => {
    assertMainRenderer(event);
    return Number.isSafeInteger(guestId) && canvasPreviewHosts.bind(guestId, binding);
  });
  ipcMain.handle('canvas-preview-capture', (event, request) => {
    assertMainRenderer(event);
    return canvasPreviewHosts.capture(request);
  });
  ipcMain.handle('canvas-preview-cancel-capture', (event, request) => {
    assertMainRenderer(event);
    return canvasPreviewHosts.cancelCapture(request?.requestId);
  });
  ipcMain.handle('canvas-thumbnail-read', (event, request) => {
    assertMainRenderer(event);
    return canvasPreviewHosts.readThumbnail(
      request?.canvasId,
      request?.designId,
      request?.revisionId,
    );
  });
  ipcMain.handle('canvas-image-save', (event, request) => {
    assertMainRenderer(event);
    return saveCanvasImage(request);
  });
  ipcMain.handle('canvas-export-source', (event, input) => {
    assertMainRenderer(event);
    return exportCanvasSource(input);
  });
  ipcMain.handle('canvas-export-source-cancel', (event, request) => {
    assertMainRenderer(event);
    exportCanvasSource.cancel(request?.requestId);
  });
  ipcMain.handle('canvas-export-design-system', (event, input) => {
    assertMainRenderer(event);
    return exportDesignSystem(input);
  });
  ipcMain.handle('canvas-create-design-system-app', (event, input) => {
    assertMainRenderer(event);
    return createApp(input);
  });
}

module.exports = { registerCanvasIpc };

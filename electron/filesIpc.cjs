const { app, clipboard, ClipboardItem, dialog, nativeImage, session, shell } = require('electron');
const fsp = require('node:fs/promises');
const path = require('node:path');
const files = require('./files.cjs');
const { canonicalDirectory, canonicalPath } = require('./filesPathSecurity.cjs');
const attachments = require('./attachments.cjs');
const imageSave = require('./imageSave.cjs');
const imageClipboard = require('./imageClipboard.cjs');
const imageThumbnails = require('./imageThumbnails.cjs');
const localImages = require('./localImages.cjs');
const { expandHome } = require('./gitRepository.cjs');
const { listFiles, readFile } = require('./workspaceFiles.cjs');
const { isRemoteSender } = require('./remoteDesktop.cjs');
const { getMainWindow } = require('./mainWindow.cjs');
const { getPanelWindow, isPanelSender } = require('./menuBarPanel.cjs');
const { showOpenDialog } = require('./openDialog.cjs');

const attachmentOwners = new WeakMap();
let nextAttachmentOwnerGeneration = 0;

function attachmentOwnerState(sender) {
  if (!sender || typeof sender !== 'object') return null;
  let state = attachmentOwners.get(sender);
  if (!state) {
    nextAttachmentOwnerGeneration += 1;
    const identity = typeof sender.id !== 'undefined' ? String(sender.id) : 'anonymous';
    state = { key: `sender:${identity}:${String(nextAttachmentOwnerGeneration)}`, watching: false };
    attachmentOwners.set(sender, state);
  }
  return state;
}

function attachmentOwnerKey(sender) {
  // A phone keeps its draft while its connection comes and goes, so its files
  // belong to no single connection.
  if (isRemoteSender(sender)) return 'remote';
  return attachmentOwnerState(sender)?.key ?? 'unknown';
}

function watchAttachmentOwner(sender, attachmentsDir) {
  if (isRemoteSender(sender)) return;
  const state = attachmentOwnerState(sender);
  if (!state || typeof sender.once !== 'function' || state.watching) return;
  state.watching = true;
  sender.once('destroyed', () => {
    attachments
      .releaseAttachmentOwner(attachmentsDir, state.key)
      .catch((error) => console.error('Failed to release attachment owner:', error));
  });
}

// The panel closes when it loses the focus, unless the dialog is a sheet of its own.
function askingPanel(sender) {
  return isPanelSender(sender) ? getPanelWindow() : null;
}

function registerFilesIpc({ desktopIpc, filesRootAccess }) {
  desktopIpc.handle('pick-directory', async (_payload, sender) => {
    const result = await showOpenDialog(askingPanel(sender), { properties: ['openDirectory'] });
    const selected = result.canceled ? null : (result.filePaths[0] ?? null);
    if (selected) await filesRootAccess.authorize(selected);
    return selected;
  });
  desktopIpc.handle('canonical-path', ({ path: target }) => {
    if (typeof target !== 'string') throw new Error('path must be a string');
    return canonicalPath(expandHome(target));
  });
  // A Remote browser has no folder dialog for the laptop; it browses with this.
  desktopIpc.handle('list-directories', async ({ path: dir }) => {
    const root = await canonicalDirectory(expandHome(dir || '~'));
    const entries = await fsp.readdir(root, { withFileTypes: true });
    const directories = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, 2000);
    const parent = path.dirname(root);
    return { path: root, parent: parent === root ? null : parent, directories };
  });
  desktopIpc.handle('pick-files', async (_payload, sender) => {
    const result = await showOpenDialog(askingPanel(sender), {
      properties: ['openFile', 'multiSelections'],
    });
    return result.canceled ? [] : result.filePaths;
  });
  // Composer pastes/drops land in the durable object store and travel to the
  // provider as ordinary @-mentioned paths.
  const attachmentsDir = attachments.attachmentStoreDirectory(app.getPath('userData'));
  const ownerFor = (sender) => {
    watchAttachmentOwner(sender, attachmentsDir);
    return attachmentOwnerKey(sender);
  };
  // Boot collects only crash-time objects absent from the manifest. Known draft
  // entries remain available to a renderer that restores them before explicit reconciliation.
  void attachments
    .reconcileDraftAttachments(attachmentsDir, [], { sweepKnownDrafts: false })
    .catch((error) => console.error('Failed to reconcile boot attachment orphans:', error));
  const thumbnailCache = path.join(attachmentsDir, 'thumbs');
  const immutableHashForPath = (filePath) => {
    const name = attachments.objectNameForPath(attachmentsDir, filePath);
    return name === null ? null : name.split('.')[0];
  };
  desktopIpc.handle('save-image', ({ dataUrl }, sender) => {
    return attachments.save(attachmentsDir, dataUrl, ownerFor(sender));
  });
  // Pasted non-image files (PDF, doc, video, ...) land in the same durable store.
  desktopIpc.handle('save-attachment', ({ name, dataUrl }, sender) => {
    return attachments.saveFile(attachmentsDir, { name, dataUrl }, ownerFor(sender));
  });
  desktopIpc.handle('discard-image', ({ path: target }, sender) => {
    return attachments.discard(attachmentsDir, target, ownerFor(sender));
  });
  desktopIpc.handle('discard-attachment', ({ path: target }, sender) => {
    return attachments.discard(attachmentsDir, target, ownerFor(sender));
  });
  desktopIpc.handle('attachment-metadata', ({ path: target }) => {
    return attachments.attachmentMetadata(attachmentsDir, target);
  });
  desktopIpc.handle('commit-attachments', ({ paths }, sender) => {
    return attachments.commitAttachments(attachmentsDir, paths, ownerFor(sender));
  });
  desktopIpc.handle('release-attachments', ({ paths }) => {
    return attachments.releaseAttachments(attachmentsDir, paths);
  });
  desktopIpc.handle('restore-attachments', ({ paths }, sender) => {
    return attachments.restoreAttachments(attachmentsDir, paths, ownerFor(sender));
  });
  desktopIpc.handle('reconcile-draft-attachments', ({ retainedPaths }, sender) => {
    // A paired browser knows only its own localStorage drafts, and the bot's panel
    // only the bot's. They may collect crash orphans, but never manifest-known
    // drafts owned by the main window.
    return attachments.reconcileDraftAttachments(attachmentsDir, retainedPaths, {
      sweepKnownDrafts: !isRemoteSender(sender) && !isPanelSender(sender),
    });
  });
  desktopIpc.handle('copy-image', ({ url }) => {
    return imageClipboard.copyImageToClipboard(url, {
      nativeImage,
      clipboard,
      ClipboardItem,
      sessionFetch: (target, init) => session.defaultSession.fetch(target, init),
    });
  });
  desktopIpc.handle('save-image-as', async ({ url, name }, sender) => {
    // Node's fetch decodes data: URLs; only the session's fetch reaches droidex-img.
    const signal = AbortSignal.timeout(30_000);
    const response =
      imageSave.saveableImageProtocol(url) === 'data:'
        ? await fetch(url, { signal })
        : await session.defaultSession.fetch(url, { signal });
    const { mime, data } = await imageSave.readImageResponse(response);
    const defaultPath = path.join(app.getPath('downloads'), imageSave.imageSaveName(name, mime));
    const result = await dialog.showSaveDialog(askingPanel(sender), { defaultPath });
    if (result.canceled || !result.filePath) return { saved: false };
    await fsp.writeFile(result.filePath, data);
    return { saved: true, filePath: result.filePath };
  });
  desktopIpc.handle('list-files', ({ dir }) => {
    return listFiles(dir);
  });
  desktopIpc.handle('read-file', ({ path: filePath }) => {
    return readFile(filePath);
  });
  // A Remote browser cannot load droidex-img URLs, so it asks for the bytes.
  // The tunnel is far slower than the protocol handler, hence the lower cap.
  desktopIpc.handle('local-image-read', ({ url }, sender) => {
    return imageThumbnails.readImageForRequest(url, {
      cacheDir: thumbnailCache,
      immutableHashForPath,
      maxBytes: isRemoteSender(sender) ? 8 * 1024 * 1024 : localImages.MAX_IMAGE_BYTES,
      sourceMaxBytes: localImages.MAX_IMAGE_BYTES,
    });
  });
  desktopIpc.handle('files-authorize-root', async ({ root }, sender) => {
    const authorized = await filesRootAccess.tokenFor(root);
    if (authorized) return authorized;
    // A paired browser already has a shell on this account, and nobody may be at
    // the laptop to answer a dialog.
    if (isRemoteSender(sender)) return filesRootAccess.authorize(root);
    const expectedRoot = await canonicalDirectory(root);
    const result = await dialog.showOpenDialog(askingPanel(sender) ?? getMainWindow(), {
      title: 'Allow Files access to this workspace',
      buttonLabel: 'Allow Files Access',
      defaultPath: expectedRoot,
      properties: ['openDirectory', 'dontAddToRecent'],
    });
    if (result.canceled || !result.filePaths[0]) {
      throw new Error('Files access was not authorized.');
    }
    const selectedRoot = await canonicalDirectory(result.filePaths[0]);
    if (selectedRoot !== expectedRoot) {
      throw new Error('Select the current workspace folder to authorize Files access.');
    }
    return filesRootAccess.authorize(selectedRoot);
  });
  desktopIpc.handle('files-list', ({ accessToken, relative }) => {
    return files.listDirectory(filesRootAccess.resolve(accessToken), relative);
  });
  desktopIpc.handle('files-preview', ({ accessToken, relative }) => {
    return files.readPreview(filesRootAccess.resolve(accessToken), relative);
  });
  desktopIpc.handle('files-write-document', ({ accessToken, relative, expected, text }) => {
    return files.writeDocument(filesRootAccess.resolve(accessToken), relative, { expected, text });
  });
  desktopIpc.handle('files-open', ({ accessToken, relative }) => {
    return files.openDefault(filesRootAccess.resolve(accessToken), relative, shell);
  });
  // An attachment can sit outside every workspace (the attachment store, a
  // picked file), so it previews from its own folder; read-file already reads
  // any path the renderer names. There is deliberately no open-with-default-app.
  desktopIpc.handle('attachment-preview', ({ path: filePath, maxBytes }) => {
    if (!path.isAbsolute(filePath)) throw new Error('Attachment path must be absolute');
    return files.readPreview(path.dirname(filePath), path.basename(filePath), { maxBytes });
  });
  desktopIpc.handle('attachment-excerpt', ({ path: filePath }) => {
    if (!path.isAbsolute(filePath)) throw new Error('Attachment path must be absolute');
    return files.readExcerpt(filePath);
  });
  desktopIpc.handle('attachment-reveal', ({ path: filePath }) => {
    if (!path.isAbsolute(filePath)) throw new Error('Attachment path must be absolute');
    return files.revealInFolder(path.dirname(filePath), path.basename(filePath), shell);
  });
  desktopIpc.handle('files-reveal', ({ accessToken, relative }) => {
    return files.revealInFolder(filesRootAccess.resolve(accessToken), relative, shell);
  });
}

module.exports = { registerFilesIpc };

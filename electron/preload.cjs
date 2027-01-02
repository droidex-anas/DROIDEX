const { contextBridge, ipcRenderer, webUtils } = require('electron');
const { CANVAS_PREVIEW_URL } = require('./canvasPreview.cjs');
const { createDesktopApi } = require('./desktopApi.cjs');

function on(channel, handler) {
  const listener = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

function payloadBytes(payload) {
  if (!payload || typeof payload.data !== 'string') return 0;
  return Buffer.byteLength(payload.data, 'utf8');
}

const TERMINAL_MAX_QUEUED_BYTES = 2 * 1024 * 1024;
const TERMINAL_MAX_INPUT_BYTES = 32 * 1024;

function wrapTerminalPort(port) {
  const queued = [];
  let queuedBytes = 0;
  let droppedBytes = 0;
  let handler = null;

  function enqueue(payload) {
    const bytes = payloadBytes(payload);
    queued.push(payload);
    queuedBytes += bytes;
    while (queuedBytes > TERMINAL_MAX_QUEUED_BYTES && queued.length > 0) {
      let dropAt = queued.findIndex(
        (item) => item && (item.kind === 'data' || item.kind === 'replay'),
      );
      if (dropAt < 0) dropAt = 0;
      const [removed] = queued.splice(dropAt, 1);
      const removedBytes = payloadBytes(removed);
      queuedBytes = Math.max(0, queuedBytes - removedBytes);
      droppedBytes += removedBytes;
    }
  }

  function markTruncation() {
    if (droppedBytes <= 0) return;
    const first = queued.find((item) => item && (item.kind === 'data' || item.kind === 'replay'));
    if (first) {
      first.truncated = true;
      first.droppedBytes = (first.droppedBytes || 0) + droppedBytes;
    } else {
      queued.unshift({
        kind: 'data',
        data: '',
        sequence: 0,
        byteOffset: 0,
        truncated: true,
        droppedBytes,
      });
    }
    droppedBytes = 0;
  }

  port.addEventListener('message', (event) => {
    const payload = event.data;
    if (payload && (payload.kind === 'data' || payload.kind === 'replay')) {
      port.postMessage({
        type: 'ack',
        bytes: payloadBytes(payload),
        byteOffset: payload.byteOffset ?? payload.totalEmittedBytes ?? 0,
      });
    }
    if (handler) handler(payload);
    else enqueue(payload);
  });
  port.start();
  return {
    postInput(data) {
      if (typeof data !== 'string' || data.length === 0) return;
      if (Buffer.byteLength(data, 'utf8') > TERMINAL_MAX_INPUT_BYTES) return;
      try {
        port.postMessage({ type: 'input', data });
      } catch {
        // port already closed
      }
    },
    onEvent(next) {
      handler = next;
      markTruncation();
      if (queued.length > 0) {
        const pending = queued.splice(0);
        queuedBytes = 0;
        for (const payload of pending) next(payload);
      }
      return () => {
        if (handler === next) handler = null;
      };
    },
    close() {
      handler = null;
      queued.length = 0;
      queuedBytes = 0;
      droppedBytes = 0;
      try {
        port.close();
      } catch {
        // already closed
      }
    },
  };
}

function subscribeTerminalPort(id) {
  const { port1, port2 } = new MessageChannel();
  const channel = wrapTerminalPort(port2);
  ipcRenderer.postMessage('terminal-subscribe', { id }, [port1]);
  return channel;
}

const STREAM_AGAIN_MS = 1000;

// The port ends with the engine it leads to. The chat's simulator is live again
// once there is another one, and then this asks for its pictures.
function streamSimulator(appSessionId) {
  let handler = () => {};
  let isJpeg = false;
  let isClosed = false;
  let port;

  function open() {
    const { port1, port2 } = new MessageChannel();
    port = port2;
    port2.addEventListener('message', async ({ data }) => {
      await handler(data);
      // The engine waits for this when it is a few frames ahead.
      port2.postMessage('seen');
    });
    port2.addEventListener('close', () => {
      port = undefined;
      // The next engine can be live before this one is known to be gone.
      setTimeout(openIfLive, STREAM_AGAIN_MS);
    });
    port2.start();
    if (isJpeg) port2.postMessage('jpeg');
    ipcRenderer.postMessage('simulator-stream', { appSessionId }, [port1]);
  }

  async function openIfLive() {
    if (isClosed) return;
    const { phase } = await ipcRenderer.invoke('simulator-state', { appSessionId });
    if (phase === 'live' && !port && !isClosed) open();
  }

  const stopListening = on('simulator-changed', (state) => {
    if (state.appSessionId === appSessionId && state.phase === 'live' && !port) open();
  });
  open();
  return {
    onFrame: (next) => {
      handler = next;
    },
    useJpeg: () => {
      isJpeg = true;
      port?.postMessage('jpeg');
    },
    close: () => {
      isClosed = true;
      stopListening();
      port?.close();
    },
  };
}

function canvasImageReply(reply) {
  if (reply.ok) return reply.asset;
  throw { code: reply.error.code, message: reply.error.message };
}

function canvasDroppedFilePath(file) {
  try {
    const filePath = webUtils.getPathForFile(file);
    if (filePath) return filePath;
  } catch {
    // A synthetic or invalid File has no selected local path.
  }
  throw { code: 'invalid_input', message: 'Drop an image from your computer.' };
}

contextBridge.exposeInMainWorld('droidex', {
  ...createDesktopApi({ invoke: (channel, payload) => ipcRenderer.invoke(channel, payload), on }),
  // Absolute path behind a dropped/pasted File ('' for clipboard snapshots).
  // File.path was removed in Electron 32; webUtils is the supported seam.
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  canvasPickImage: async (canvasId) => {
    const reply = await ipcRenderer.invoke('canvas-pick-image', { canvasId });
    return reply === null ? null : canvasImageReply(reply);
  },
  canvasDropImage: async (canvasId, file) => {
    const filePath = canvasDroppedFilePath(file);
    return canvasImageReply(await ipcRenderer.invoke('canvas-drop-image', { canvasId, filePath }));
  },
  canvasPasteSvg: async (canvasId, svg) =>
    canvasImageReply(await ipcRenderer.invoke('canvas-paste-svg', { canvasId, svg })),
  canvasImportFigma: async (canvasId, link) => {
    const reply = await ipcRenderer.invoke('canvas-import-figma', { canvasId, link });
    if (reply.ok) return reply.figma;
    throw { code: reply.error.code, message: reply.error.message };
  },
  canvasPickKitImage: async () => {
    const reply = await ipcRenderer.invoke('canvas-pick-kit-image');
    return reply === null ? null : canvasImageReply(reply);
  },
  canvasDropKitImage: async (file) => {
    const filePath = canvasDroppedFilePath(file);
    return canvasImageReply(await ipcRenderer.invoke('canvas-drop-kit-image', { filePath }));
  },
  canvasReadKitImage: (assetId) => ipcRenderer.invoke('canvas-read-kit-image', { assetId }),
  // The owned source every Canvas preview guest loads, and the only way the
  // board can ask main to end one. Main owns the registry of guests it
  // attached, so an ID it does not recognise is refused.
  canvasPreviewUrl: CANVAS_PREVIEW_URL,
  canvasPreviewBind: (guestId, binding) =>
    ipcRenderer.invoke('canvas-preview-bind', { guestId, binding }),
  canvasPreviewTerminate: (guestId) => ipcRenderer.invoke('canvas-preview-terminate', { guestId }),
  canvasPreviewCapture: (request) => ipcRenderer.invoke('canvas-preview-capture', request),
  canvasPreviewCancelCapture: (requestId) =>
    ipcRenderer.invoke('canvas-preview-cancel-capture', { requestId }),
  canvasThumbnailRead: (canvasId, designId, revisionId) =>
    ipcRenderer.invoke('canvas-thumbnail-read', { canvasId, designId, revisionId }),
  canvasImageSave: (requestId, suggestedName) =>
    ipcRenderer.invoke('canvas-image-save', { requestId, suggestedName }),
  canvasSvgSave: (svg, suggestedName) =>
    ipcRenderer.invoke('canvas-image-save', { format: 'svg', svg, suggestedName }),
  canvasExportSource: (canvasId, ref, project) =>
    ipcRenderer.invoke(
      'canvas-export-source',
      project === undefined
        ? { canvasId, ref }
        : {
            canvasId,
            ref,
            project: { appSessionId: project.appSessionId, folder: project.folder },
            requestId: project.requestId,
          },
    ),
  canvasExportSourceCancel: (requestId) =>
    ipcRenderer.invoke('canvas-export-source-cancel', { requestId }),
  canvasExportDesignSystem: (ref) => ipcRenderer.invoke('canvas-export-design-system', { ref }),
  canvasCreateDesignSystemApp: (ref) =>
    ipcRenderer.invoke('canvas-create-design-system-app', { ref }),
  terminalSubscribe: (id) => subscribeTerminalPort(id),
  simulator: {
    support: () => ipcRenderer.invoke('simulator-support'),
    hasProject: (folder) => ipcRenderer.invoke('simulator-has-project', { folder }),
    devices: () => ipcRenderer.invoke('simulator-devices'),
    bodies: (udid) => ipcRenderer.invoke('simulator-bodies', { udid }),
    choices: () => ipcRenderer.invoke('simulator-choices'),
    add: ({ typeId, runtimeId }) => ipcRenderer.invoke('simulator-add', { typeId, runtimeId }),
    shutDown: (udid) => ipcRenderer.invoke('simulator-shut-down', { udid }),
    restart: (appSessionId, udid) =>
      ipcRenderer.invoke('simulator-restart', { appSessionId, udid }),
    state: (appSessionId) => ipcRenderer.invoke('simulator-state', { appSessionId }),
    onState: (handler) => on('simulator-changed', handler),
    attach: (appSessionId, udid, { takeOverFrom } = {}) =>
      ipcRenderer.invoke('simulator-attach', { appSessionId, udid, takeOverFrom }),
    detach: (appSessionId) => ipcRenderer.invoke('simulator-detach', { appSessionId }),
    setShown: (appSessionId, shown) =>
      ipcRenderer.send('simulator-set-shown', { appSessionId, shown }),
    stream: (appSessionId) => streamSimulator(appSessionId),
    input: (appSessionId, event) => ipcRenderer.invoke('simulator-input', { appSessionId, event }),
    dismissNote: (appSessionId, id) =>
      ipcRenderer.invoke('simulator-dismiss-note', { appSessionId, id }),
    restoreInput: (appSessionId) => ipcRenderer.invoke('simulator-restore-input', { appSessionId }),
    read: (appSessionId) => ipcRenderer.invoke('simulator-read', { appSessionId }),
    sourceOf: (appSessionId, { box, element }) =>
      ipcRenderer.invoke('simulator-source', { appSessionId, box, element }),
    app: (appSessionId) => ipcRenderer.invoke('simulator-app', { appSessionId }),
    screenshot: (appSessionId) => ipcRenderer.invoke('simulator-screenshot', { appSessionId }),
    setAppearance: (appSessionId, appearance) =>
      ipcRenderer.invoke('simulator-set-appearance', { appSessionId, appearance }),
    setTextSize: (appSessionId, size) =>
      ipcRenderer.invoke('simulator-set-text-size', { appSessionId, size }),
    run: (appSessionId, { folder, scheme }) =>
      ipcRenderer.invoke('simulator-run', { appSessionId, folder, scheme }),
    cancelRun: (appSessionId) => ipcRenderer.invoke('simulator-cancel-run', { appSessionId }),
  },
  macPermissions: {
    status: () => ipcRenderer.invoke('mac-permissions-status'),
    request: (name) => ipcRenderer.invoke('mac-permissions-request', { name }),
  },
  menuBar: {
    preference: () => ipcRenderer.invoke('menu-bar-preference-get'),
    setPreference: ({ app, bot, botSize, botDropsDown }) =>
      ipcRenderer.invoke('menu-bar-preference-set', { app, bot, botSize, botDropsDown }),
    onPreference: (handler) => on('menu-bar-preference-changed', handler),
    setChats: (chats) => ipcRenderer.invoke('menu-bar-chats-set', { chats }),
    onNewChat: (handler) => on('menu-bar-new-chat', () => handler()),
    takeNewChat: () => ipcRenderer.invoke('menu-bar-new-chat-take'),
    setBot: ({ name, status, icon }) =>
      ipcRenderer.invoke('menu-bar-bot-set', { name, status, icon }),
    followBot: ({ message, at, decisions }) =>
      ipcRenderer.invoke('menu-bar-bot-news', { message, at, decisions }),
    onBotHandover: (handler) => on('menu-bar-bot-handover', handler),
    panel: {
      ready: () => ipcRenderer.invoke('menu-bar-panel-ready'),
      view: () => ipcRenderer.invoke('menu-bar-panel-view'),
      onView: (handler) => on('menu-bar-panel-view-changed', handler),
      drag: (height) => ipcRenderer.send('menu-bar-panel-drag', { height }),
      settle: () => ipcRenderer.invoke('menu-bar-panel-settle'),
      hold: (isHeld) => ipcRenderer.send('menu-bar-panel-hold', { isHeld }),
      makeRoom: (isNeeded) => ipcRenderer.send('menu-bar-panel-room', { isNeeded }),
      close: () => ipcRenderer.invoke('menu-bar-panel-close'),
      openInApp: (appSessionId) =>
        ipcRenderer.invoke('menu-bar-panel-open-in-app', { appSessionId }),
    },
  },
  signIns: {
    browsers: () => ipcRenderer.invoke('sign-ins-browsers'),
    sites: ({ browser, profile }) => ipcRenderer.invoke('sign-ins-sites', { browser, profile }),
    importSites: ({ browser, profile, sites, into, newProfile }) =>
      ipcRenderer.invoke('sign-ins-import', { browser, profile, sites, into, newProfile }),
    signedIn: ({ profile }) => ipcRenderer.invoke('sign-ins-signed-in', { profile }),
    forget: ({ profile, site }) => ipcRenderer.invoke('sign-ins-forget', { profile, site }),
    profiles: () => ipcRenderer.invoke('browser-profiles'),
    keepPages: ({ pages }) => ipcRenderer.invoke('browser-profiles-keep-pages', { pages }),
    createProfile: ({ name }) => ipcRenderer.invoke('browser-profiles-create', { name }),
    renameProfile: ({ id, name }) => ipcRenderer.invoke('browser-profiles-rename', { id, name }),
    removeProfile: ({ id }) => ipcRenderer.invoke('browser-profiles-remove', { id }),
    useProfile: ({ browserSessionId, id }) =>
      ipcRenderer.invoke('browser-profiles-use', { browserSessionId, id }),
    logins: () => ipcRenderer.invoke('sign-ins-logins'),
    addLogin: ({ site, username, password }) =>
      ipcRenderer.invoke('sign-ins-add-login', { site, username, password }),
    removeLogin: ({ origin }) => ipcRenderer.invoke('sign-ins-remove-login', { origin }),
    setAlways: ({ origin, always }) =>
      ipcRenderer.invoke('sign-ins-set-always', { origin, always }),
    setOffers: ({ enabled }) => ipcRenderer.invoke('sign-ins-set-offers', { enabled }),
  },
  yourPcs: {
    state: () => ipcRenderer.invoke('your-pcs', { type: 'state' }),
    showCode: () => ipcRenderer.invoke('your-pcs', { type: 'showCode' }),
    hideCode: () => ipcRenderer.invoke('your-pcs', { type: 'hideCode' }),
    find: ({ code }) => ipcRenderer.invoke('your-pcs', { type: 'find', code }),
    add: () => ipcRenderer.invoke('your-pcs', { type: 'add' }),
    dropFound: () => ipcRenderer.invoke('your-pcs', { type: 'dropFound' }),
    remove: ({ id }) => ipcRenderer.invoke('your-pcs', { type: 'remove', id }),
    control: ({ id, allowed }) => ipcRenderer.invoke('your-pcs', { type: 'control', id, allowed }),
    ping: ({ id }) => ipcRenderer.invoke('your-pcs', { type: 'ping', id }),
    leave: () => ipcRenderer.invoke('your-pcs', { type: 'leave' }),
    onChanged: (handler) => on('your-pcs-changed', handler),
  },
  // Values go straight to main: the bridge forwards them without keeping them, and they never enter the renderer's store.
  secrets: {
    submit: ({ requestId, value, label }) =>
      ipcRenderer.invoke('secrets-submit', { requestId, value, label }),
    useSaved: ({ requestId, secretId }) =>
      ipcRenderer.invoke('secrets-use-saved', { requestId, secretId }),
    decline: ({ requestId }) => ipcRenderer.invoke('secrets-decline', { requestId }),
    approve: ({ requestId }) => ipcRenderer.invoke('secrets-approve', { requestId }),
    signIn: ({ requestId, username, password, save }) =>
      ipcRenderer.invoke('secrets-sign-in', { requestId, username, password, save }),
    useSavedLogin: ({ requestId, always }) =>
      ipcRenderer.invoke('secrets-use-saved-login', { requestId, always }),
    signedIn: ({ requestId, reload }) =>
      ipcRenderer.invoke('secrets-signed-in', { requestId, reload }),
    add: ({ name, label, service, value }) =>
      ipcRenderer.invoke('secrets-add', { name, label, service, value }),
    askFigma: () => ipcRenderer.invoke('secrets-ask-figma'),
    list: () => ipcRenderer.invoke('secrets-list'),
    replace: ({ id, value }) => ipcRenderer.invoke('secrets-replace', { id, value }),
    rename: ({ id, label }) => ipcRenderer.invoke('secrets-rename', { id, label }),
    disconnect: ({ id, origin }) => ipcRenderer.invoke('secrets-disconnect', { id, origin }),
    check: ({ id }) => ipcRenderer.invoke('secrets-check', { id }),
    remove: ({ id }) => ipcRenderer.invoke('secrets-remove', { id }),
    onChanged: (listener) => on('secrets-changed', () => listener()),
    available: () => ipcRenderer.invoke('secrets-available'),
    clients: {
      list: () => ipcRenderer.invoke('secrets-clients-list'),
      connect: ({ harness }) => ipcRenderer.invoke('secrets-clients-connect', { harness }),
      disconnect: ({ harness }) => ipcRenderer.invoke('secrets-clients-disconnect', { harness }),
      setChatAccess: ({ harness, chatAccess }) =>
        ipcRenderer.invoke('secrets-clients-set-chat-access', { harness, chatAccess }),
      movePort: () => ipcRenderer.invoke('secrets-clients-move-port', {}),
    },
  },
});

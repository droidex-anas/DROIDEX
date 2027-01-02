const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadApi(invokeResult, platform = 'darwin') {
  const calls = [];
  let api;
  const ipcRenderer = {
    invoke(channel, payload) {
      calls.push({ channel, payload });
      return Promise.resolve(invokeResult);
    },
  };
  const source = readFileSync(path.join(__dirname, 'preload.cjs'), 'utf8');
  vm.runInNewContext(source, {
    process: { platform },
    require(name) {
      // The preview guest's owned source has one owner; the preload reads it
      // from there rather than repeating the URL.
      if (name === './canvasPreview.cjs') return require('./canvasPreview.cjs');
      if (name === './desktopApi.cjs') return require('./desktopApi.cjs');
      if (name !== 'electron') throw new Error(`Unexpected preload dependency: ${name}`);
      return {
        contextBridge: {
          exposeInMainWorld(_name, exposed) {
            api = exposed;
          },
        },
        ipcRenderer,
      };
    },
  });
  return { api, calls };
}

// Each row is one exposed method: the channel it invokes and the exact payload
// it sends. Methods that take no renderer input must send no payload at all.
const invokeContract = [
  [
    'notify',
    [
      'Bot',
      'Finished',
      { silent: true, appSessionId: 'app-1', picture: 'data:image/png;base64,Zg==' },
    ],
    'notify',
    {
      title: 'Bot',
      body: 'Finished',
      silent: true,
      appSessionId: 'app-1',
      picture: 'data:image/png;base64,Zg==',
    },
  ],
  [
    'nativeBrowserReserve',
    ['browser-1', 'https://example.test', 'desktop'],
    'native-browser-reserve',
    { browserSessionId: 'browser-1', savedUrl: 'https://example.test', savedMode: 'desktop' },
  ],
  [
    'gitMarkTurnStart',
    ['/repo', 'client-1'],
    'git-mark-turn-start',
    { dir: '/repo', ownerId: 'client-1' },
  ],
  [
    'gitAdoptTurnBaseline',
    ['/repo', 'client-1', 'app-1'],
    'git-adopt-turn-baseline',
    { dir: '/repo', clientRef: 'client-1', appSessionId: 'app-1' },
  ],
  [
    'menuBar.setPreference',
    [{ bot: false, extra: true }],
    'menu-bar-preference-set',
    { app: undefined, bot: false, botSize: undefined, botDropsDown: undefined },
  ],
  ['menuBar.setChats', [[]], 'menu-bar-chats-set', { chats: [] }],
  [
    'menuBar.setBot',
    [{ name: 'Anne', status: 'Working', icon: { x1: 'a', x2: 'b' }, extra: true }],
    'menu-bar-bot-set',
    { name: 'Anne', status: 'Working', icon: { x1: 'a', x2: 'b' } },
  ],
  ['menuBar.panel.openInApp', ['app-1'], 'menu-bar-panel-open-in-app', { appSessionId: 'app-1' }],
  ['setAppIcon', ['dark'], 'app-set-icon', { mode: 'dark' }],
  ['linkPreview', ['https://example.com/a'], 'link-preview', { url: 'https://example.com/a' }],
  [
    'saveAttachment',
    ['notes.pdf', 'data:application/pdf;base64,Zg=='],
    'save-attachment',
    { name: 'notes.pdf', dataUrl: 'data:application/pdf;base64,Zg==' },
  ],
  [
    'restoreAttachments',
    [['/tmp/chat-attachments/objects/' + 'a'.repeat(64) + '.png']],
    'restore-attachments',
    { paths: ['/tmp/chat-attachments/objects/' + 'a'.repeat(64) + '.png'] },
  ],
  [
    'canvasImageSave',
    ['capture-1', 'design', new Uint8Array([1, 2, 3])],
    'canvas-image-save',
    { requestId: 'capture-1', suggestedName: 'design' },
  ],
  [
    'canvasExportSource',
    [
      'canvas_1',
      { designId: 'd', revisionId: 'r' },
      { appSessionId: 'app-1', folder: 'design/a', requestId: 'export-1', extra: true },
    ],
    'canvas-export-source',
    {
      canvasId: 'canvas_1',
      ref: { designId: 'd', revisionId: 'r' },
      project: { appSessionId: 'app-1', folder: 'design/a' },
      requestId: 'export-1',
    },
  ],
  [
    'canvasExportSourceCancel',
    ['export-1'],
    'canvas-export-source-cancel',
    { requestId: 'export-1' },
  ],
  [
    'canvasSvgSave',
    ['<svg/>', 'mark'],
    'canvas-image-save',
    { format: 'svg', svg: '<svg/>', suggestedName: 'mark' },
  ],
  ['setAutomaticDiagnostics', [false], 'diagnostics-preference-set', { enabled: false }],
  ['setHardwareAcceleration', [false], 'hardware-acceleration-preference-set', { enabled: false }],
  [
    'setWindowAppearance',
    [{ translucent: true, backgroundColor: '#0a0a0a' }],
    'window-appearance-set',
    { translucent: true, backgroundColor: '#0a0a0a' },
  ],
  ['macPermissions.status', [], 'mac-permissions-status', undefined],
  ['getAppUpdate', [], 'app-update-get', undefined],
  ['checkAppUpdate', [true], 'app-update-check', true],
  ['downloadAppUpdate', [], 'app-update-download', undefined],
  ['restartToUpdate', [], 'app-update-restart', undefined],
  ['getAutomaticDiagnostics', [], 'diagnostics-preference-get', undefined],
  ['getHardwareAcceleration', [], 'hardware-acceleration-preference-get', undefined],
  ['githubInstall', [], 'github-install', undefined],
  ['githubAuthenticate', [], 'github-authenticate', undefined],
  ['githubCancelSetup', [], 'github-cancel-setup', undefined],
  ['getPerformanceMetrics', [], 'get-performance-metrics', undefined],
  ['systemIdleTime', [], 'system-idle-time', undefined],
  ['powerTier', [], 'power-tier', undefined],
  ['sidecarStatus', [], 'sidecar-status', undefined],
];

test('invoke methods send closed payloads and return the main-process result unchanged', async () => {
  const mainResult = { shown: false, reason: 'failed' };
  for (const [method, args, channel, payload] of invokeContract) {
    const { api, calls } = loadApi(mainResult);
    const call = method.split('.').reduce((owner, name) => owner[name], api);
    assert.equal(await call(...args), mainResult, method);
    assert.equal(calls.length, 1, method);
    assert.equal(calls[0].channel, channel, method);
    // The payload is built inside the preload's realm; copy it before comparing.
    const sent = calls[0].payload === undefined ? undefined : structuredClone(calls[0].payload);
    assert.deepEqual(sent, payload, method);
  }
});

test('only macOS is offered the macOS permissions', () => {
  assert.equal('macPermissions' in loadApi(undefined, 'win32').api, false);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const {
  CANVAS_PREVIEW_CSP,
  CANVAS_PREVIEW_URL,
  canvasPreviewDocument,
} = require('./canvasPreview.cjs');
const {
  CANVAS_PREVIEW_PARTITION,
  canvasPreviewSessionReady,
  configureCanvasPreviewSession,
} = require('./canvasPreviewSession.cjs');
const { createCanvasPreviewHosts } = require('./canvasPreviewHosts.cjs');

/** The design's frame, whose every probe is a promise the test settles. */
function createGeneratedFrame() {
  const probes = [];
  return {
    probes,
    executeJavaScript(code) {
      return new Promise((resolve, reject) => {
        probes.push({ code, settle: resolve, fail: () => reject(new Error('frame gone')) });
      });
    },
  };
}

function createGuest(id, frames = []) {
  const listeners = new Map();
  const captures = [];
  return {
    id,
    captures,
    identity: { designId: 'dsg_01', revisionId: 'rev_01', generation: 1 },
    displayScale: 2,
    crashes: 0,
    destroyed: false,
    windowOpenHandler: null,
    webRtcPolicy: null,
    mainFrame: { frames },
    executeJavaScript(script) {
      return Promise.resolve(script === 'devicePixelRatio' ? this.displayScale : this.identity);
    },
    capturePage(rect, options) {
      return new Promise((resolve, reject) => captures.push({ rect, options, resolve, reject }));
    },
    isDestroyed() {
      return this.destroyed;
    },
    setWebRTCIPHandlingPolicy(policy) {
      this.webRtcPolicy = policy;
    },
    forcefullyCrashRenderer() {
      this.crashes += 1;
    },
    setWindowOpenHandler(handler) {
      this.windowOpenHandler = handler;
    },
    on(event, listener) {
      listeners.set(event, listener);
      return this;
    },
    emit(event, ...args) {
      const listener = listeners.get(event);
      if (!listener) throw new Error(`No listener for ${event}`);
      listener(...args);
    },
  };
}

/** Timers a test fires itself; nothing here waits on wall-clock time. */
function createClock() {
  const intervals = new Set();
  const deadlines = new Set();
  return {
    clock: {
      schedule(task, delayMs) {
        const entry = { task, delayMs };
        deadlines.add(entry);
        return () => deadlines.delete(entry);
      },
      repeat(task, everyMs) {
        const entry = { task, everyMs };
        intervals.add(entry);
        return () => intervals.delete(entry);
      },
    },
    pending: () => ({ intervals: intervals.size, deadlines: deadlines.size }),
    deadlineMs: () => [...deadlines].map((entry) => entry.delayMs),
    /** One turn of every live probe interval. */
    tick() {
      for (const entry of [...intervals]) entry.task();
    },
    /** Fires every deadline that is still waiting. */
    expire() {
      for (const entry of [...deadlines]) {
        deadlines.delete(entry);
        entry.task();
      }
    },
  };
}

function createHosts(canCapture = () => true) {
  const logged = [];
  const clock = createClock();
  return {
    hosts: createCanvasPreviewHosts({
      log: (message) => logged.push(message),
      clock: clock.clock,
      canCapture,
    }),
    logged,
    clock,
  };
}

test('the intermediate forbids network sources and allows only local images and fonts', () => {
  const directives = new Map(
    CANVAS_PREVIEW_CSP.split('; ').map((directive) => {
      const [name, ...values] = directive.split(' ');
      return [name, values.join(' ')];
    }),
  );

  assert.equal(directives.get('default-src'), "'none'");
  assert.equal(directives.get('connect-src'), "'none'");
  assert.equal(directives.get('frame-src'), 'about:');
  assert.equal(directives.get('img-src'), 'data: droidex-canvas-preview:');
  assert.equal(directives.get('font-src'), 'data: droidex-canvas-preview:');
  // The generated document is inline script and inline style, and inherits this
  // policy through `srcdoc`; nothing beyond that is allowed.
  assert.equal(directives.get('script-src'), "'unsafe-inline'");
  assert.equal(directives.get('style-src'), "'unsafe-inline'");
  assert.equal(CANVAS_PREVIEW_CSP.includes('unsafe-eval'), false);
  assert.equal(/https?:|\*/.test(CANVAS_PREVIEW_CSP), false);
});

test('the served document carries a sandboxed frame and no closable inline script', () => {
  const document = canvasPreviewDocument();

  assert.match(document, /<iframe sandbox="allow-scripts" referrerpolicy="no-referrer"/);
  assert.equal(document.includes('allow-same-origin'), false);
  // The intermediate's own script holds the in-frame reporter as a JSON literal
  // with `<` escaped, and writes the tags it wraps it in as JS escapes, so the
  // document has exactly one script element and nothing inside it can end it.
  assert.equal(document.split('<script').length, 2);
  assert.equal(document.split('</script>').length, 2);
});

test('main terminates a guest it attached without asking the guest', () => {
  const { hosts, logged } = createHosts();
  const guest = createGuest(7);

  hosts.attach(guest);

  assert.deepEqual(guest.windowOpenHandler({ url: 'https://example.invalid/' }), {
    action: 'deny',
  });
  assert.equal(hosts.terminate(7), true);
  assert.equal(guest.crashes, 1);
  assert.match(logged.join('\n'), /Ending preview guest 7: the renderer asked for it/);
});

test('main refuses a guest ID it never attached', () => {
  const { hosts } = createHosts();
  const guest = createGuest(7);

  hosts.attach(guest);

  assert.equal(hosts.terminate(8), false);
  assert.equal(guest.crashes, 0);
});

test('a preview frame is bound once to its canvas and loses that binding on close', () => {
  const { hosts } = createHosts();
  const frame = createGeneratedFrame();
  const guest = createGuest(42, [frame]);
  const canvasA = { kind: 'canvas', canvasId: 'canvas-a' };
  hosts.attach(guest);
  assert.equal(hosts.bindingForFrame(42, frame), null);
  assert.equal(hosts.bind(42, { kind: 'canvas', canvasId: '../canvas-a' }), false);
  assert.equal(hosts.bind(42, canvasA), true);
  assert.deepEqual(hosts.bindingForFrame(42, frame), canvasA);
  assert.equal(hosts.bindingForFrame(42, {}), null);
  assert.equal(hosts.bind(42, canvasA), true);
  assert.equal(hosts.bind(42, { kind: 'canvas', canvasId: 'canvas-b' }), false);
  assert.equal(hosts.bind(42, { kind: 'kit' }), false);
  hosts.terminate(42);
  assert.equal(hosts.bindingForFrame(42, frame), null);
});

test('a kit-bound guest cannot be rebound to a canvas', () => {
  const { hosts } = createHosts();
  const frame = createGeneratedFrame();
  hosts.attach(createGuest(43, [frame]));
  assert.equal(hosts.bind(43, { kind: 'kit' }), true);
  assert.equal(hosts.bind(43, { kind: 'canvas', canvasId: 'canvas-a' }), false);
  assert.deepEqual(hosts.bindingForFrame(43, frame), { kind: 'kit' });
});

test("main's own watchdog ends an unresponsive guest", () => {
  const { hosts, logged } = createHosts();
  const guest = createGuest(11);

  hosts.attach(guest);
  guest.emit('unresponsive');

  assert.equal(guest.crashes, 1);
  assert.match(logged.join('\n'), /Ending preview guest 11: unresponsive/);
  // Already ended, so a later renderer request has nothing left to end.
  assert.equal(hosts.terminate(11), false);
});

test('a guest that is gone or destroyed leaves the registry', () => {
  const { hosts } = createHosts();
  const gone = createGuest(2);
  const destroyed = createGuest(3);

  hosts.attach(gone);
  hosts.attach(destroyed);
  gone.emit('render-process-gone', {}, { reason: 'killed' });
  destroyed.emit('destroyed');

  assert.equal(hosts.terminate(2), false);
  assert.equal(hosts.terminate(3), false);
});

test('a destroyed guest is reported as owned but never crashed again', () => {
  const { hosts } = createHosts();
  const guest = createGuest(5);

  hosts.attach(guest);
  guest.destroyed = true;

  assert.equal(hosts.terminate(5), true);
  assert.equal(guest.crashes, 0);
});

test('the guest refuses navigation away from the owned source', () => {
  const { hosts } = createHosts();
  const guest = createGuest(9);
  hosts.attach(guest);

  const blocked = { prevented: false, preventDefault: () => (blocked.prevented = true) };
  const allowed = { prevented: false, preventDefault: () => (allowed.prevented = true) };
  guest.emit('will-navigate', blocked, 'https://example.invalid/');
  guest.emit('will-navigate', allowed, CANVAS_PREVIEW_URL);

  assert.equal(blocked.prevented, true);
  assert.equal(allowed.prevented, false);
});

test('the guest loses every network path at its own session', async () => {
  const { hosts } = createHosts();
  const guest = createGuest(21);
  hosts.attach(guest);

  // CSP cannot bound WebRTC: `connect-src` does not govern ICE, and Chromium
  // never shipped the `webrtc` directive. Claiming it would be a lie.
  assert.equal(CANVAS_PREVIEW_CSP.includes('webrtc'), false);
  assert.equal(guest.webRtcPolicy, 'disable_non_proxied_udp');

  const configured = { handled: [], proxy: null, requested: [], checked: null, device: null };
  await configureCanvasPreviewSession(
    {
      protocol: {
        handle(scheme, serve) {
          configured.handled.push({ scheme, serve });
        },
      },
      setProxy(proxy) {
        configured.proxy = proxy;
        return Promise.resolve();
      },
      setPermissionRequestHandler(handler) {
        handler({}, 'media', (allowed) => configured.requested.push(allowed));
        handler({}, 'clipboard-read', (allowed) => configured.requested.push(allowed));
      },
      setPermissionCheckHandler(handler) {
        configured.checked = handler({}, 'media', 'droidex-canvas-preview://preview', {});
      },
      setDevicePermissionHandler(handler) {
        configured.device = handler({
          deviceType: 'usb',
          origin: 'droidex-canvas-preview://preview',
        });
      },
    },
    'serve',
  );

  // The owned scheme is served on the guest's session; nothing else is.
  assert.deepEqual(configured.handled, [{ scheme: 'droidex-canvas-preview', serve: 'serve' }]);
  // Every TCP connection, including WebRTC's P2P sockets, goes to a dead proxy,
  // and loopback is explicitly not bypassed.
  assert.deepEqual(configured.proxy, {
    mode: 'fixed_servers',
    proxyRules: 'http://127.0.0.1:1',
    proxyBypassRules: '<-loopback>',
  });
  assert.deepEqual(configured.requested, [false, false]);
  assert.equal(configured.checked, false);
  assert.equal(configured.device, false);
  // In memory only: a `persist:` partition would keep storage for generated code.
  assert.equal(CANVAS_PREVIEW_PARTITION.startsWith('persist:'), false);
});

test('main ends a guest whose design stops answering, one probe at a time', () => {
  const { hosts, logged, clock } = createHosts();
  const frame = createGeneratedFrame();
  const guest = createGuest(31, [frame]);
  hosts.attach(guest);

  clock.tick();
  clock.tick();

  // One probe in flight, and it asks the frame for a literal, not a heartbeat.
  assert.equal(frame.probes.length, 1);
  assert.equal(frame.probes[0].code, '0');
  clock.expire();

  assert.equal(guest.crashes, 1);
  assert.match(logged.join('\n'), /Ending preview guest 31: its design stopped responding/);
  // The probe timers went with the guest, and a late answer reaches nothing.
  assert.deepEqual(clock.pending(), { intervals: 0, deadlines: 0 });
  frame.probes[0].settle(0);
});

test('a design that keeps answering is probed again and never ended', () => {
  const { hosts, clock } = createHosts();
  const frame = createGeneratedFrame();
  const guest = createGuest(32, [frame]);
  hosts.attach(guest);

  clock.tick();
  frame.probes[0].settle(0);
  return Promise.resolve().then(() => {
    // The answered probe released its deadline rather than ending the guest.
    assert.deepEqual(clock.pending(), { intervals: 1, deadlines: 0 });
    clock.expire();
    assert.equal(guest.crashes, 0);
    clock.tick();
    assert.equal(frame.probes.length, 2);
  });
});

test('a guest with no design mounted yet is probed, not ended', () => {
  const { hosts, clock } = createHosts();
  const guest = createGuest(33);
  hosts.attach(guest);

  clock.tick();
  clock.expire();

  assert.equal(guest.crashes, 0);
  assert.deepEqual(clock.pending(), { intervals: 1, deadlines: 0 });
});

test('a guest that goes away releases its probe timers', () => {
  const { hosts, clock } = createHosts();
  const gone = createGuest(34, [createGeneratedFrame()]);
  const destroyed = createGuest(35, [createGeneratedFrame()]);
  hosts.attach(gone);
  hosts.attach(destroyed);
  clock.tick();
  assert.deepEqual(clock.pending(), { intervals: 2, deadlines: 2 });

  gone.emit('render-process-gone', {}, { reason: 'killed' });
  destroyed.emit('destroyed');

  assert.deepEqual(clock.pending(), { intervals: 0, deadlines: 0 });
});

test('the intermediate measures its message cap in bytes', () => {
  const { preview, reply } = runIntermediate();

  // 1,100 astral characters are about 2,200 UTF-16 code units but 4,400 bytes.
  // A code-unit cap would accept this diagnostics event; the byte cap drops it.
  reply({
    event: 'diagnostics',
    diagnostics: [{ code: 'preview_error', message: '😀'.repeat(1_100) }],
  });

  assert.deepEqual(JSON.parse(preview.drain()), {
    nonce: 'a'.repeat(32),
    designId: 'dsg_01',
    revisionId: 'rev_01',
    generation: 1,
    events: [],
    dropped: 1,
  });
});

/**
 * The intermediate's own script, run against a stand-in for its document: what
 * it posts to the generated frame, and `reply` for the frame's messages back.
 */
function runIntermediate() {
  const document = canvasPreviewDocument();
  const script = document.slice(
    document.lastIndexOf('<script>') + 8,
    document.lastIndexOf('</script>'),
  );
  const posted = [];
  const contentWindow = { postMessage: (message) => posted.push(message) };
  let receive = null;
  const context = vm.createContext({
    document: { querySelector: () => ({ contentWindow }) },
    addEventListener: (type, listener) => {
      if (type === 'message') receive = listener;
    },
    TextEncoder,
    // No answer deadline fires here; the test settles every question itself.
    setTimeout: () => 0,
    clearTimeout: () => undefined,
  });
  vm.runInContext(script, context);
  const preview = context.__droidexCanvasPreview;
  const nonce = 'a'.repeat(32);
  assert.equal(
    preview.start({ nonce, html: '', designId: 'dsg_01', revisionId: 'rev_01', generation: 1 }),
    'started',
  );
  return {
    preview,
    posted,
    reply: (data) =>
      receive({ source: contentWindow, data: Object.assign({ canvasPreview: nonce }, data) }),
  };
}

test('the intermediate refuses a locate that names too many, empty or overlong elements', () => {
  const { preview, posted } = runIntermediate();
  const ids = (count) => Array.from({ length: count }, (_, index) => `el_${index}`);

  for (const request of [
    { elementIds: ids(9) },
    { elementIds: [''] },
    { elementIds: ['e'.repeat(129)] },
    { elementIds: 'el_1' },
    null,
  ])
    assert.equal(preview.locate(request), 'invalid_request');
  assert.deepEqual(posted, []);
  preview.locate({ elementIds: ids(8) });
  assert.equal(posted.length, 1);
});

test("a locate is answered only by its own reply, never a probe's that echoes its sequence", async () => {
  const { preview, posted, reply } = runIntermediate();
  const rect = { x: 1, y: 2, width: 30, height: 40 };
  const probed = preview.probe({ at: { x: 5, y: 5 } });
  const located = preview.locate({ elementIds: ['el_1'] });
  const settled = [];
  void probed.then(() => settled.push('probe'));
  void located.then(() => settled.push('locate'));
  assert.deepEqual(
    posted.map(({ command, sequence }) => [command, sequence]),
    [
      ['probe', 1],
      ['locate', 2],
    ],
  );

  reply({ event: 'probe', sequence: 2, element: { elementId: 'el_1', rect } });
  reply({ event: 'locate', sequence: 1, rects: [rect] });
  await new Promise(setImmediate);
  assert.deepEqual(settled, []);

  reply({ event: 'locate', sequence: 2, rects: [rect] });
  assert.deepEqual(JSON.parse(await located), [rect]);
});

test('a probe answer keeps its path whole, and one without a path answers nothing', async () => {
  const { preview, posted, reply } = runIntermediate();
  const rect = { x: 1, y: 2, width: 30, height: 40 };
  const answer = (element) => {
    const asked = preview.probe({ at: { x: 5, y: 5 } });
    reply({ event: 'probe', sequence: posted.at(-1).sequence, element });
    return asked.then(JSON.parse);
  };
  // A path is an identity, so one past the text cap is kept whole.
  const instancePath = '0/'.repeat(300) + '0';
  assert.deepEqual(await answer({ elementId: 'el_1', instancePath, rect }), {
    elementId: 'el_1',
    instancePath,
    rect,
    text: null,
  });
  assert.equal(await answer({ elementId: 'el_1', rect }), null);
});

test('a vector answer has its own cap and carries only markup or a known refusal', async () => {
  const { preview, posted, reply } = runIntermediate();
  const answer = (data) => {
    const asked = preview.vector();
    reply({ event: 'vector', sequence: posted.at(-1).sequence, ...data });
    return asked.then(JSON.parse);
  };
  const svg = `<svg>${'x'.repeat(8_000)}</svg>`;
  assert.deepEqual(await answer({ svg }), { svg });
  assert.deepEqual(await answer({ refused: 'not_vector', svg: 42 }), { refused: 'not_vector' });
  assert.equal(await answer({ refused: 'anything' }), null);
});

test('a pick or hover by path is passed on only for an element id and a path of child indices', () => {
  const { preview, posted } = runIntermediate();
  const properties = ['color'];
  for (const named of [
    { elementId: '', instancePath: '0/1' },
    { elementId: 'el_1', instancePath: '0/../1' },
    { elementId: 'el_1', instancePath: 4 },
  ]) {
    assert.equal(preview.pick({ ...named, properties, sequence: 1 }), 'invalid_request');
    assert.equal(preview.hover(named), 'invalid_request');
  }
  assert.deepEqual(posted, []);
  preview.pick({ elementId: 'el_1', instancePath: '0/1', properties, sequence: 2 });
  void preview.hover({ elementId: 'el_1', instancePath: '0/1', x: 4, y: 4 });
  assert.deepEqual(
    posted.map(({ command, elementId, instancePath, x }) => [command, elementId, instancePath, x]),
    [
      ['pick', 'el_1', '0/1', undefined],
      ['hover', 'el_1', '0/1', undefined],
    ],
  );
});

test('a tree answer has its own cap, and each node is rebuilt or the answer refused', async () => {
  const { preview, posted, reply } = runIntermediate();
  const answer = (data, from = 0) => {
    const asked = preview.tree({ from });
    assert.equal(posted.at(-1).from, from);
    reply({ event: 'tree', sequence: posted.at(-1).sequence, from, ...data });
    return asked.then(JSON.parse);
  };
  const node = { elementId: 'el_1', instancePath: '0/0', tagName: 'main', depth: 0 };
  // Far over the 4096 bytes any other event may measure.
  const nodes = Array.from({ length: 400 }, () => node);
  assert.deepEqual(await answer({ nodes, cap: 400, truncated: true }), {
    nodes,
    from: 0,
    cap: 400,
    truncated: true,
  });
  assert.deepEqual(
    await answer({ nodes: [{ ...node, style: 'x' }], cap: 400, truncated: false }, 400),
    { nodes: [node], from: 400, cap: 400, truncated: false },
  );
  for (const refused of [
    { nodes: [...nodes, node], cap: 400, truncated: true },
    { nodes: [{ ...node, instancePath: '0/x' }], cap: 400, truncated: false },
    { nodes: [{ ...node, depth: -1 }], cap: 400, truncated: false },
    { nodes: [node], cap: 400 },
    // The cap is the reporter's to name, never the intermediate's to fill in.
    { nodes: [node], truncated: false },
    { nodes: [node], cap: 10, truncated: false },
    // A page from somewhere else than asked.
    { nodes: [node], from: 3, cap: 400, truncated: false },
  ])
    assert.equal(await answer(refused), null);
  for (const from of [undefined, -1, 1.5, '0'])
    assert.equal(preview.tree({ from }), 'invalid_request');
});
test('a guest is not attachable until the preview session is configured', async () => {
  // The module that configures the session is what reports readiness, so main
  // has no second flag to forget: an unconfigured session routes DIRECT, and a
  // guest attached then has a live network however correct its partition is.
  const held = Promise.withResolvers();
  const guestSession = {
    protocol: { handle() {} },
    setProxy: () => held.promise,
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
  };

  const configuring = configureCanvasPreviewSession(guestSession, () => undefined);
  assert.equal(canvasPreviewSessionReady(guestSession), false, 'ready before the proxy is set');

  held.resolve();
  await configuring;

  assert.equal(canvasPreviewSessionReady(guestSession), true);
  // Readiness belongs to the session that was configured, not to the module.
  assert.equal(canvasPreviewSessionReady({}), false);
});

const captureRequest = {
  requestId: 'capture_01',
  guestId: 41,
  canvasId: 'cv_01',
  designId: 'dsg_01',
  revisionId: 'rev_01',
  generation: 1,
  width: 720,
  height: 720,
  scaleFactor: 2,
  retain: false,
};

function capturedImage(width = 1440, height = 1440) {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12, 'ascii');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return { isEmpty: () => false, toPNG: () => bytes };
}

test('main captures only the attached guest at CSS size and device scale, and keys its cache by revision', async () => {
  const { hosts, clock } = createHosts();
  const guest = createGuest(41);
  hosts.attach(guest);

  const capture = hosts.capture(captureRequest);
  await new Promise(setImmediate);
  assert.deepEqual(guest.captures[0].rect, { x: 0, y: 0, width: 720, height: 720 });
  assert.deepEqual(guest.captures[0].options, { stayHidden: true });
  guest.captures[0].resolve(capturedImage());

  const result = await capture;
  assert.equal(result.ok, true);
  assert.equal(result.mediaType, 'image/png');
  assert.deepEqual(hosts.readThumbnail('cv_01', 'dsg_01', 'rev_01'), result.bytes);
  assert.equal(hosts.readThumbnail('cv_01', 'dsg_01', 'rev_02'), null);
  assert.deepEqual(clock.pending(), { intervals: 1, deadlines: 0 });
});

test('a capture at a scale the display does not draw is drawn again by Chromium at that scale', async () => {
  const { hosts } = createHosts();
  const guest = createGuest(41);
  const sent = [];
  guest.debugger = {
    attached: false,
    isAttached: () => guest.debugger.attached,
    attach: () => (guest.debugger.attached = true),
    detach: () => (guest.debugger.attached = false),
    sendCommand(method, params) {
      sent.push({ method, params });
      return Promise.resolve({ data: capturedImage(2160, 2160).toPNG().toString('base64') });
    },
  };
  hosts.attach(guest);

  const capture = hosts.capture({ ...captureRequest, scaleFactor: 3 });
  await new Promise(setImmediate);
  guest.captures[0].resolve(capturedImage());
  const result = await capture;
  assert.equal(result.ok, true);
  assert.equal(result.bytes.readUInt32BE(16), 2160);
  const clip = { x: 0, y: 0, width: 720, height: 720, scale: 1.5 };
  assert.deepEqual(sent, [{ method: 'Page.captureScreenshot', params: { format: 'png', clip } }]);
  assert.equal(guest.debugger.attached, false);
});

test('a Poster at 1x on a 3x display is drawn by Chromium without a native image over the caps', async () => {
  const { hosts } = createHosts();
  const guest = createGuest(41);
  guest.displayScale = 3;
  const sent = [];
  guest.debugger = {
    attached: false,
    isAttached: () => guest.debugger.attached,
    attach: () => (guest.debugger.attached = true),
    detach: () => (guest.debugger.attached = false),
    sendCommand(method, params) {
      sent.push(params.clip.scale);
      return Promise.resolve({ data: capturedImage(1728, 2304).toPNG().toString('base64') });
    },
  };
  hosts.attach(guest);

  const poster = { ...captureRequest, width: 1728, height: 2304, scaleFactor: 1 };
  const result = await hosts.capture(poster);
  assert.equal(result.ok, true);
  assert.deepEqual([result.bytes.readUInt32BE(16), result.bytes.readUInt32BE(20)], [1728, 2304]);
  assert.equal(guest.captures.length, 0);
  assert.deepEqual(sent, [1 / 3]);
});

test('a save reads the capture kept for its own request, not the revision’s latest picture', async () => {
  const { hosts } = createHosts();
  const guest = createGuest(41);
  hosts.attach(guest);
  const captureAt = async (requestId, scaleFactor, side) => {
    const capture = hosts.capture({ ...captureRequest, requestId, scaleFactor, retain: true });
    await new Promise(setImmediate);
    guest.captures.at(-1).resolve(capturedImage(side, side));
    assert.equal((await capture).ok, true);
  };
  await captureAt('capture_1x', 1, 720);
  await captureAt('capture_2x', 2, 1440);
  await captureAt('capture_released', 2, 1440);

  assert.equal(hosts.readThumbnail('cv_01', 'dsg_01', 'rev_01').readUInt32BE(16), 1440);
  assert.equal(hosts.takeCapture('capture_1x').readUInt32BE(16), 720);
  assert.equal(hosts.takeCapture('capture_1x'), null);
  assert.equal((await hosts.capture({ ...captureRequest, requestId: 'capture_2x' })).ok, false);
  assert.equal(hosts.cancelCapture('capture_released'), true);
  assert.equal(hosts.takeCapture('capture_released'), null);
  assert.equal(hosts.takeCapture('capture_2x').readUInt32BE(16), 1440);
});

test('a capture over the pixel caps is refused with the largest scale that fits', async () => {
  const { hosts } = createHosts();
  hosts.attach(createGuest(41));
  const refusal = async (side, scaleFactor) =>
    (await hosts.capture({ ...captureRequest, width: side, height: side, scaleFactor })).error
      .message;
  assert.equal(await refusal(1800, 3), 'Too large at 3x; try 2x.');
  assert.equal(await refusal(4000, 2), 'Too large at 2x; try 1x.');
  assert.equal(await refusal(5000, 1), 'Too large to capture at 1x.');
});

test('a kit-bound guest is captured without a canvas, and main keeps no copy', async () => {
  const { hosts } = createHosts();
  const kitGuest = createGuest(41);
  const canvasGuest = createGuest(42);
  hosts.attach(kitGuest);
  hosts.attach(canvasGuest);
  hosts.bind(41, { kind: 'kit' });
  hosts.bind(42, { kind: 'canvas', canvasId: 'cv_01' });
  const kitRequest = { ...captureRequest, canvasId: null };

  const refused = await hosts.capture({ ...kitRequest, requestId: 'capture_02', guestId: 42 });
  assert.equal(refused.ok, false);
  const capture = hosts.capture(kitRequest);
  await new Promise(setImmediate);
  kitGuest.captures[0].resolve(capturedImage());

  assert.equal((await capture).ok, true);
  assert.equal(canvasGuest.captures.length, 0);
  assert.equal(hosts.readThumbnail('kit', 'dsg_01', 'rev_01'), null);
});

test('capture timeout ends overdue native work once and releases every guest timer', async () => {
  const { hosts, clock } = createHosts();
  const guest = createGuest(41);
  hosts.attach(guest);

  const capture = hosts.capture(captureRequest);
  await new Promise(setImmediate);
  assert.deepEqual(clock.deadlineMs(), [6_000]);
  clock.expire();
  assert.deepEqual(await capture, {
    ok: false,
    error: {
      code: 'capture_unavailable',
      message: 'Capturing this design took too long. Keep its preview open and try again.',
    },
  });
  assert.equal(guest.crashes, 1);
  assert.equal(hosts.terminate(41), false);
  guest.captures[0].resolve(capturedImage());
  await Promise.resolve();
  assert.equal(hosts.readThumbnail('cv_01', 'dsg_01', 'rev_01'), null);
  assert.deepEqual(clock.pending(), { intervals: 0, deadlines: 0 });
});

test('caller cancellation leaves the native deadline armed until main ends the guest', async () => {
  const { hosts, clock } = createHosts();
  const guest = createGuest(41);
  hosts.attach(guest);
  const capture = hosts.capture(captureRequest);
  await new Promise(setImmediate);

  assert.equal(hosts.cancelCapture('capture_01'), true);
  assert.equal((await capture).error.code, 'capture_unavailable');
  assert.equal(hosts.cancelCapture('capture_01'), false);
  assert.deepEqual(clock.deadlineMs(), [6_000]);
  clock.expire();

  assert.equal(guest.crashes, 1);
  assert.deepEqual(clock.pending(), { intervals: 0, deadlines: 0 });
  guest.captures[0].resolve(capturedImage());
  await new Promise(setImmediate);
  clock.expire();
  assert.equal(guest.crashes, 1);
  assert.equal(hosts.readThumbnail('cv_01', 'dsg_01', 'rev_01'), null);
});

test('a generation change while capture is in flight discards the old pixels', async () => {
  const { hosts, clock } = createHosts();
  const guest = createGuest(41);
  hosts.attach(guest);

  const capture = hosts.capture(captureRequest);
  await new Promise(setImmediate);
  guest.identity = { ...guest.identity, generation: 2 };
  guest.captures[0].resolve(capturedImage());

  assert.equal((await capture).error.code, 'capture_unavailable');
  assert.equal(hosts.readThumbnail('cv_01', 'dsg_01', 'rev_01'), null);
  assert.deepEqual(clock.pending(), { intervals: 1, deadlines: 0 });
});

test('one native capture owns a guest slot through cancellation until its compositor settles', async () => {
  const { hosts, clock } = createHosts();
  const guest = createGuest(41);
  hosts.attach(guest);
  const first = hosts.capture(captureRequest);
  await new Promise(setImmediate);

  for (const revisionId of ['rev_01', 'rev_02']) {
    const refused = hosts.capture({
      ...captureRequest,
      requestId: `capture_${revisionId}`,
      revisionId,
    });
    await new Promise(setImmediate);
    assert.equal(guest.captures.length, 1);
    assert.equal((await refused).ok, false);
  }
  assert.equal(guest.captures.length, 1);
  hosts.cancelCapture('capture_01');
  await first;
  const afterCancel = hosts.capture({ ...captureRequest, requestId: 'capture_after_cancel' });
  await new Promise(setImmediate);
  assert.equal(guest.captures.length, 1);
  assert.equal((await afterCancel).ok, false);

  guest.captures[0].resolve(capturedImage());
  await new Promise(setImmediate);
  assert.deepEqual(clock.pending(), { intervals: 1, deadlines: 0 });
  const next = hosts.capture({ ...captureRequest, requestId: 'capture_next' });
  await new Promise(setImmediate);
  assert.equal(guest.captures.length, 2);
  guest.captures[1].resolve(capturedImage());
  assert.equal((await next).ok, true);
});

test('abort and guest release settle a capture once and discard late pixels', async () => {
  const { hosts, clock } = createHosts();
  const guest = createGuest(41);
  hosts.attach(guest);
  const first = hosts.capture(captureRequest);
  await new Promise(setImmediate);
  assert.equal(hosts.cancelCapture('capture_01'), true);
  assert.equal((await first).error.code, 'capture_unavailable');
  assert.equal(hosts.cancelCapture('capture_01'), false);
  guest.captures[0].resolve(capturedImage());
  await new Promise(setImmediate);

  const second = hosts.capture({ ...captureRequest, requestId: 'capture_02' });
  await new Promise(setImmediate);
  guest.emit('destroyed');
  assert.equal((await second).error.code, 'capture_unavailable');
  guest.captures[1].resolve(capturedImage());
  await Promise.resolve();
  assert.equal(hosts.readThumbnail('cv_01', 'dsg_01', 'rev_01'), null);
  assert.deepEqual(clock.pending(), { intervals: 0, deadlines: 0 });
});

test('unavailable, oversized and mismatched captures return a curated refusal', async () => {
  const { hosts } = createHosts();
  assert.equal((await hosts.capture(captureRequest)).error.code, 'capture_unavailable');
  const guest = createGuest(41);
  hosts.attach(guest);
  assert.equal(
    (await hosts.capture({ ...captureRequest, width: 8192, height: 8192 })).error.code,
    'capture_unavailable',
  );
  guest.identity = { designId: 'dsg_01', revisionId: 'rev_other', generation: 1 };
  assert.equal((await hosts.capture(captureRequest)).error.code, 'capture_unavailable');
  assert.equal(guest.captures.length, 0, 'a different mounted revision was never captured');
  guest.identity = { designId: 'dsg_01', revisionId: 'rev_01', generation: 2 };
  assert.equal((await hosts.capture(captureRequest)).error.code, 'capture_unavailable');
  guest.identity.generation = 1;
  const pending = hosts.capture(captureRequest);
  await new Promise(setImmediate);
  guest.captures[0].resolve(capturedImage(720, 720));
  assert.equal((await pending).error.code, 'capture_unavailable');
  assert.equal(hosts.readThumbnail('cv_01', 'dsg_01', 'rev_01'), null);
});

test('a locked display refuses capture before and after the compositor answers', async () => {
  let locked = true;
  const { hosts } = createHosts(() => !locked);
  const guest = createGuest(41);
  hosts.attach(guest);
  assert.equal((await hosts.capture(captureRequest)).error.code, 'capture_unavailable');
  assert.equal(guest.captures.length, 0);

  locked = false;
  const pending = hosts.capture(captureRequest);
  await new Promise(setImmediate);
  locked = true;
  guest.captures[0].resolve(capturedImage());
  assert.equal((await pending).error.code, 'capture_unavailable');
  assert.equal(hosts.readThumbnail('cv_01', 'dsg_01', 'rev_01'), null);
});

test('a forgotten guest leaves its thumbnail for the board, and window close releases them', async () => {
  const { hosts, clock } = createHosts();
  const first = createGuest(41);
  const second = createGuest(42);
  for (const guest of [first, second]) {
    hosts.attach(guest);
    const capturing = hosts.capture({
      ...captureRequest,
      guestId: guest.id,
      canvasId: `cv_${guest.id}`,
      requestId: `capture_${guest.id}`,
    });
    await new Promise(setImmediate);
    guest.captures[0].resolve(capturedImage());
    assert.equal((await capturing).ok, true);
  }
  assert.ok(hosts.readThumbnail('cv_41', 'dsg_01', 'rev_01'));
  assert.ok(hosts.readThumbnail('cv_42', 'dsg_01', 'rev_01'));

  // The board shows a frame that lost its live slot by its last capture.
  first.emit('destroyed');
  assert.ok(hosts.readThumbnail('cv_41', 'dsg_01', 'rev_01'));
  assert.ok(hosts.readThumbnail('cv_42', 'dsg_01', 'rev_01'));
  hosts.clear();
  hosts.clear();
  assert.equal(hosts.readThumbnail('cv_42', 'dsg_01', 'rev_01'), null);
  assert.deepEqual(clock.pending(), { intervals: 0, deadlines: 0 });
  assert.equal(hosts.terminate(42), false);
});

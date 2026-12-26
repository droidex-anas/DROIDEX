import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { createAppDocument, createDrawingDocument } from './appBlockDocument';
import { DEFAULT_APP_THEME, type AppBlockTheme } from './appBlockRuntime';

function documentRuntime() {
  const events = new EventTarget();
  const messages: unknown[] = [];
  const variables = new Map<string, string>();
  class MathElement {
    innerHTML = '';
    constructor(readonly latex = '') {}
    getAttribute(name: string) {
      return name === 'data-latex' ? this.latex : null;
    }
    hasAttribute() {
      return false;
    }
  }
  const parent = {
    postMessage: (message: { type: string }) => {
      if (message.type !== 'droidex:prompt-port') messages.push(message);
    },
  };
  const style = {
    colorScheme: '',
    setProperty: (key: string, value: string) => variables.set(key, value),
  };
  const window = {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    droidex: undefined as
      | {
          readonly theme: AppBlockTheme;
          renderMath: (element: MathElement, latex: string) => Promise<boolean>;
        }
      | undefined,
  };
  const script = /<script>([\s\S]*?)<\/script>/.exec(
    createAppDocument('', 'app', DEFAULT_APP_THEME, 'token'),
  )?.[1];
  assert.ok(script);
  vm.runInNewContext(script, {
    window,
    parent,
    document: {
      documentElement: { style },
      querySelectorAll: () => [],
    },
    Element: MathElement,
    CustomEvent,
    MessageChannel,
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    CSS: { supports: (_property: string, value: string) => /^#[\da-f]{6}$/i.test(value) },
    addEventListener: window.addEventListener,
    removeEventListener: window.removeEventListener,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  assert.ok(window.droidex);
  const api = window.droidex;
  const send = (data: Record<string, unknown>, overrides: Record<string, unknown> = {}) => {
    const event = new Event('message');
    Object.assign(event, { source: parent, data, ...overrides });
    events.dispatchEvent(event);
  };
  const sendTheme = (theme: unknown, overrides: Record<string, unknown> = {}) =>
    send(
      { type: 'droidex:theme-update', instanceId: 'app', bridgeToken: 'token', theme },
      overrides,
    );
  return { api, MathElement, events, messages, variables, style, send, sendTheme };
}

test('only authenticated parent themes update CSS, the getter, and the change event', () => {
  const runtime = documentRuntime();
  const { api, events, sendTheme, variables, style } = runtime;
  const changes: unknown[] = [];
  events.addEventListener('droidex:themechange', (event) => {
    assert.ok(event instanceof CustomEvent);
    changes.push(event.detail);
  });
  assert.equal(api.theme.accent, DEFAULT_APP_THEME.accent);
  const theme = { ...DEFAULT_APP_THEME, colorScheme: 'light', accent: '#123456' };
  sendTheme(theme, { source: {} });
  sendTheme(theme, {
    data: { type: 'droidex:theme-update', instanceId: 'app', bridgeToken: 'wrong', theme },
  });
  sendTheme(theme, {
    data: { type: 'droidex:theme-update', instanceId: 'other', bridgeToken: 'token', theme },
  });
  sendTheme({ ...theme, accent: 'url(https://example.com)' });
  sendTheme({ ...theme, colorScheme: 'invalid' });
  assert.equal(changes.length, 0);
  assert.equal(variables.size, 0);

  sendTheme(theme);
  assert.equal(style.colorScheme, 'light');
  assert.equal(variables.get('--app-accent'), '#123456');
  // Every colour of the theme, which is all of it but the scheme.
  assert.equal(variables.size, Object.keys(DEFAULT_APP_THEME).length - 1);
  assert.equal(api.theme.accent, '#123456');
  assert.equal(changes[0], api.theme);
  assert.ok(Object.isFrozen(api.theme));
  theme.accent = '#abcdef';
  assert.equal(api.theme.accent, '#123456');
});

test('a script failure is reported before the App can announce readiness', () => {
  const runtime = documentRuntime();
  const errors = () =>
    runtime.messages.filter(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'droidex:app-error',
    );

  runtime.events.dispatchEvent(
    Object.assign(new Event('error'), { message: 'Invalid or unexpected token' }),
  );
  runtime.events.dispatchEvent(
    Object.assign(new Event('unhandledrejection'), { reason: new Error('   ') }),
  );

  assert.deepEqual(JSON.parse(JSON.stringify(errors())), [
    {
      type: 'droidex:app-error',
      instanceId: 'app',
      bridgeToken: 'token',
      message: 'Invalid or unexpected token',
    },
    {
      type: 'droidex:app-error',
      instanceId: 'app',
      bridgeToken: 'token',
      message: 'The interactive App failed to start.',
    },
  ]);
});

test('early math waits for an authenticated host handshake, and repeated handshakes are answered', async () => {
  const runtime = documentRuntime();
  const element = new runtime.MathElement();
  const rendered = runtime.api.renderMath(element, 'x^2');
  await Promise.resolve();
  assert.deepEqual(runtime.messages, []);

  const handshake = { type: 'droidex:host-ready', instanceId: 'app', bridgeToken: 'token' };
  runtime.send({ ...handshake, bridgeToken: 'wrong' });
  await Promise.resolve();
  assert.deepEqual(runtime.messages, []);
  runtime.send(handshake);
  runtime.send(handshake);
  await Promise.resolve();

  assert.deepEqual(JSON.parse(JSON.stringify(runtime.messages)), [
    { type: 'droidex:app-ready', instanceId: 'app', bridgeToken: 'token' },
    { type: 'droidex:app-ready', instanceId: 'app', bridgeToken: 'token' },
    {
      type: 'droidex:render-math',
      instanceId: 'app',
      bridgeToken: 'token',
      requestId: 'app-math-1',
      latex: 'x^2',
      displayMode: false,
    },
  ]);
  runtime.send({
    type: 'droidex:math-rendered',
    instanceId: 'app',
    bridgeToken: 'token',
    requestId: 'app-math-1',
    html: '<math><msup><mi>x</mi><mn>2</mn></msup></math>',
  });
  assert.equal(await rendered, true);
  assert.match(element.innerHTML, /<math>/);
});

test('an App being drawn runs no script of its own', () => {
  const drawing = createDrawingDocument('app', DEFAULT_APP_THEME, 'token');
  const scripts = /script-src ([^;]+)/.exec(drawing)?.[1];
  assert.equal(scripts, "'nonce-token'");
  assert.match(drawing, /connect-src 'none'/);
});

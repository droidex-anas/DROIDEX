import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunningAppFrame } from './AppBlockFrame';
import {
  DEFAULT_APP_THEME,
  appBlockErrorFromMessage,
  appBlockMathRequestFromMessage,
  createAppBridgeGuard,
  createAppHeightScheduler,
  renderAppBlockMath,
} from './appBlockRuntime';
import { createAppDocument } from './appBlockDocument';

test('the running document loads assets only from approved font and component CDNs', () => {
  const document = createAppDocument('<main>app</main>', 'app-policy', DEFAULT_APP_THEME);

  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(document)?.[1];
  assert.ok(policy);
  const directives = Object.fromEntries(
    policy.split('; ').map((directive) => {
      const [name, ...sources] = directive.split(' ');
      return [name, sources];
    }),
  );
  const componentCdns = ['https://cdn.jsdelivr.net', 'https://cdnjs.cloudflare.com'];
  assert.deepEqual(directives, {
    'default-src': ["'none'"],
    'script-src': ["'unsafe-inline'", ...componentCdns],
    'style-src': ["'unsafe-inline'", 'https://fonts.googleapis.com', ...componentCdns],
    'font-src': ['data:', 'https://fonts.gstatic.com', ...componentCdns],
    'img-src': ['data:', 'blob:', ...componentCdns],
    'media-src': ['data:', 'blob:'],
    'connect-src': componentCdns,
    'worker-src': ["'none'"],
    'frame-src': ["'none'"],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
  });
});

test('a running App mounts in a script-only sandbox', () => {
  const html = renderToStaticMarkup(
    createElement(RunningAppFrame, {
      source: '<button>Safe app</button>',
      instanceId: 'app-2',
    }),
  );

  assert.match(html, /sandbox="allow-scripts"/);
  assert.doesNotMatch(html, /allow-same-origin/);
  assert.match(html, /referrerPolicy="no-referrer"/i);
  assert.match(html, /title="Interactive App block"/);
});

test('height reports coalesce on a timer so a hidden host window still measures', () => {
  // Regression: the host applied measured heights on an animation frame, which
  // a hidden or minimized window never runs. The frame stays behind its build
  // surface until a height lands, so that report cannot depend on painting.
  const applied: number[] = [];
  const scheduler = createAppHeightScheduler((height) => applied.push(height));

  scheduler.schedule(400);
  scheduler.schedule(520);
  scheduler.schedule(610);
  assert.deepEqual(applied, [], 'a burst applies nothing synchronously');

  return new Promise<void>((resolve) => {
    setTimeout(() => {
      assert.deepEqual(applied, [610], 'a burst collapses into the newest height');

      scheduler.schedule(700);
      scheduler.cancel();
      setTimeout(() => {
        assert.deepEqual(applied, [610], 'a cancelled scheduler applies nothing');
        resolve();
      });
    });
  });
});

test('the host accepts bounded runtime errors only from the mounted App document', () => {
  assert.equal(
    appBlockErrorFromMessage(
      {
        type: 'droidex:app-error',
        instanceId: 'app-error',
        bridgeToken: 'token',
        message: 'Invalid or unexpected token',
      },
      'app-error',
      'token',
    ),
    'Invalid or unexpected token',
  );
  assert.equal(
    appBlockErrorFromMessage(
      {
        type: 'droidex:app-error',
        instanceId: 'app-error',
        bridgeToken: 'wrong',
        message: 'Invalid or unexpected token',
      },
      'app-error',
      'token',
    ),
    undefined,
  );
  assert.equal(
    appBlockErrorFromMessage(
      {
        type: 'droidex:app-error',
        instanceId: 'app-error',
        bridgeToken: 'token',
        message: 'x'.repeat(501),
      },
      'app-error',
      'token',
    ),
    undefined,
  );
});

test('the App bridge bounds math work, deduplicates heights, and ignores a failed App', () => {
  const guard = createAppBridgeGuard(2);
  assert.equal(guard.acceptHeight(400), true);
  assert.equal(guard.acceptHeight(400), false);
  assert.equal(guard.startMath(), true);
  assert.equal(guard.startMath(), true);
  assert.equal(guard.startMath(), false);

  // A failed App cannot resize the chat after its recovery surface is selected.
  const failed = createAppBridgeGuard();
  failed.fail();
  assert.equal(failed.acceptHeight(1_366), false);
});

test('the math bridge accepts only bounded requests for the mounted App', () => {
  assert.deepEqual(
    appBlockMathRequestFromMessage(
      {
        type: 'droidex:render-math',
        instanceId: 'app-4',
        bridgeToken: 'token',
        requestId: 'math-1',
        latex: String.raw`y = \beta_0 + \beta_1 x`,
        displayMode: true,
      },
      'app-4',
      'token',
    ),
    {
      requestId: 'math-1',
      latex: String.raw`y = \beta_0 + \beta_1 x`,
      displayMode: true,
    },
  );
  assert.equal(
    appBlockMathRequestFromMessage(
      {
        type: 'droidex:render-math',
        instanceId: 'other',
        bridgeToken: 'token',
        requestId: 'math-1',
        latex: 'x',
        displayMode: false,
      },
      'app-4',
      'token',
    ),
    undefined,
  );
  assert.equal(
    appBlockMathRequestFromMessage(
      {
        type: 'droidex:render-math',
        instanceId: 'app-4',
        bridgeToken: 'token',
        requestId: 'math-1',
        latex: 'x'.repeat(20_001),
        displayMode: false,
      },
      'app-4',
      'token',
    ),
    undefined,
  );
  assert.equal(
    appBlockMathRequestFromMessage(
      {
        type: 'droidex:render-math',
        instanceId: 'app-4',
        bridgeToken: 'wrong',
        requestId: 'math-1',
        latex: 'x',
        displayMode: false,
      },
      'app-4',
      'expected',
    ),
    undefined,
  );
});

test('the local math renderer produces native MathML without iframe network access', async () => {
  const html = await renderAppBlockMath({
    requestId: 'math-2',
    latex: String.raw`\frac{-b \pm \sqrt{b^2 - 4ac}}{2a}`,
    displayMode: true,
  });

  assert.match(html, /<math/);
  assert.match(html, /display="block"/);
  assert.match(html, /<mfrac>/);
  assert.doesNotMatch(html, /<script/i);
});

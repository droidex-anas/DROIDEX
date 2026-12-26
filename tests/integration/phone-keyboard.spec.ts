import { devices, expect, test, type Page } from '@playwright/test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { sessionSummary } from '../../src/test/sessionSummary';

// Chromium has no on-screen keyboard, so this stands in for iOS Safari's: it
// rises over the page on a tap into a field, reports its height only once it
// has arrived, and pans the page to reveal a field it would cover.
const KEYBOARD_PX = 300;
const RISE_MS = 250;

const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13'];
test.use({
  userAgent,
  deviceScaleFactor,
  isMobile,
  hasTouch,
  viewport: { width: 390, height: 664 },
});

function stubKeyboard({ keyboardPx, riseMs }: { keyboardPx: number; riseMs: number }) {
  const fieldSelector = 'input, textarea, [contenteditable="true"]';
  const target = new EventTarget();
  // Covered rather than visible: until the page's viewport meta is read, a
  // mobile layout viewport is far taller than the screen.
  let covered = 0;
  let offsetTop = 0;
  let open = false;
  let tappedAt = -Infinity;
  Object.defineProperties(target, {
    height: { get: () => innerHeight - covered },
    width: { get: () => innerWidth },
    offsetTop: { get: () => offsetTop },
    offsetLeft: { value: 0 },
    scale: { value: 1 },
  });
  Object.defineProperty(window, 'visualViewport', { value: target });
  // `top` is where the keyboard's top edge is on screen.
  const keyboard = { top: 0, cover: 0, start: 0, from: 0, to: 0 };
  const move = (to: number) => {
    keyboard.from = keyboard.cover;
    keyboard.to = to;
    keyboard.start = performance.now();
    window.setTimeout(() => {
      covered = to;
      target.dispatchEvent(new Event('resize'));
    }, riseMs);
  };
  const frame = (now: number) => {
    const t = Math.min(1, (now - keyboard.start) / riseMs);
    keyboard.cover = keyboard.from + (keyboard.to - keyboard.from) * t;
    keyboard.top = innerHeight - keyboard.cover;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  Object.assign(window, { keyboard });
  addEventListener('resize', () => target.dispatchEvent(new Event('resize')));
  addEventListener('pointerdown', () => (tappedAt = performance.now()), true);
  // Bubbling to window, this runs after the page's own focus handlers, where
  // Safari scrolls the field into view.
  addEventListener('focusin', (event) => {
    if (!(event.target instanceof Element) || !event.target.matches(fieldSelector)) return;
    if (!open && performance.now() - tappedAt < 500) {
      open = true;
      move(keyboardPx);
    }
    const visibleBottom = innerHeight - keyboardPx;
    const bottom = event.target.getBoundingClientRect().bottom;
    if (open && bottom > visibleBottom && bottom <= innerHeight) {
      offsetTop = bottom + 8 - visibleBottom;
      target.dispatchEvent(new Event('scroll'));
    }
  });
  addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Element && event.relatedTarget.matches(fieldSelector))
      return;
    if (!open) return;
    open = false;
    offsetTop = 0;
    move(0);
  });
}

async function openChat(page: Page) {
  await page.addInitScript(stubKeyboard, { keyboardPx: KEYBOARD_PX, riseMs: RISE_MS });
  await page.addInitScript(() => {
    window.localStorage.setItem('droid-workspaces', JSON.stringify(['/repo']));
  });
  await page.routeWebSocket(
    (url) => url.searchParams.has('bridgeProtocol'),
    (socket) => {
      let seq = 0;
      const emit = (event: ServerEvent) => {
        seq += 1;
        socket.send(
          JSON.stringify({
            type: 'events.batch',
            generation: 'phone-keyboard-test',
            firstSeq: seq,
            lastSeq: seq,
            events: [{ seq, event }],
          }),
        );
      };
      socket.onMessage((message) => {
        const command = JSON.parse(String(message)) as ClientCommand;
        if (command.type === 'connect') emit({ type: 'connection', status: 'connected' });
        if (command.type === 'session.loadHistory')
          emit({
            type: 'session.history',
            appSessionId: command.appSessionId,
            progress: [],
            childSessions: [],
            transcripts: [],
          });
        if (command.type === 'sessions.list')
          emit({
            type: 'sessions.list',
            sessions: [
              sessionSummary('chat', {
                title: 'Fix the flaky parser test',
                workspaceKind: 'folder',
                updatedAt: Date.now(),
                cwd: '/repo',
              }),
            ],
            earlierSessionsByCwd: {},
            catalogComplete: true,
          });
      });
    },
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Open navigation' }).tap();
  await page.getByText('Fix the flaky parser test').first().tap();
  await expect(page.getByRole('heading', { name: 'Fix the flaky parser test' })).toBeVisible();
}

interface Sample {
  composerBottom: number;
  keyboardTop: number;
  headerTop: number;
}

/**
 * Every frame for a while, where the user sees them: the composer against the
 * keyboard, and the header, both moved up by however far the page is panned.
 */
function sampleFrames(page: Page, ms: number) {
  return page.evaluate(async (ms) => {
    const samples: Sample[] = [];
    const end = performance.now() + ms;
    while (performance.now() < end) {
      await new Promise(requestAnimationFrame);
      const composer = document
        .querySelector('[aria-label="Prompt"]')
        ?.closest('[data-keyboard-motion="avoid"]');
      const header = document.querySelector('header');
      if (!composer || !header) continue;
      const pan = window.visualViewport?.offsetTop ?? 0;
      samples.push({
        composerBottom: composer.getBoundingClientRect().bottom - pan,
        keyboardTop: (window as unknown as { keyboard: { top: number } }).keyboard.top,
        headerTop: header.getBoundingClientRect().top - pan,
      });
    }
    return samples;
  }, ms);
}

async function tapPrompt(page: Page) {
  const sampling = sampleFrames(page, RISE_MS * 3);
  await page.getByRole('textbox', { name: 'Prompt' }).tap();
  return await sampling;
}

test('a tapped composer rides above the keyboard, with the header in place', async ({ page }) => {
  await openChat(page);
  const screen = page.viewportSize()?.height ?? 0;
  const keyboardTop = screen - KEYBOARD_PX;

  // The first keyboard is sized by a guess until the browser reports it.
  await tapPrompt(page);
  await expect(page.locator('html')).toHaveAttribute('data-keyboard', '');
  const settled = await sampleFrames(page, 50);
  expect(settled.at(-1)?.composerBottom).toBeCloseTo(keyboardTop, 0);
  expect(settled.at(-1)?.headerTop).toBe(0);

  await page.getByRole('heading', { name: 'Fix the flaky parser test' }).tap();
  await expect(page.locator('html')).not.toHaveAttribute('data-keyboard');
  const closed = await sampleFrames(page, RISE_MS * 2);
  expect(closed.at(-1)?.composerBottom).toBeGreaterThan(keyboardTop + KEYBOARD_PX / 2);

  // Known now, the keyboard is followed in one move: never over the composer,
  // and the page never pans the header away. A slide starts on the frame after
  // the one it was asked for, so the composer is held to where the keyboard
  // was a frame before.
  const frames = await tapPrompt(page);
  expect(frames.length).toBeGreaterThan(5);
  frames.forEach((frame, index) => {
    const keyboardBefore = frames[Math.max(0, index - 1)].keyboardTop;
    expect(frame.composerBottom).toBeLessThanOrEqual(Math.ceil(keyboardBefore) + 1);
    expect(frame.headerTop).toBe(0);
  });
  expect(frames.at(-1)?.composerBottom).toBeCloseTo(keyboardTop, 0);
});

// The production preview host, exercised through the app's own window, the owned
// privileged scheme and the `will-attach-webview` hardening main installs before
// the renderer loads anything. Nothing here fakes a boundary.

import assert from 'node:assert/strict';
import { expect, test, type Page } from '@playwright/test';
import type { SourceFiles } from '@droidex/protocol';
import {
  PREVIEW_STARTED,
  previewStartScript,
  type PreviewInstance,
} from '../../src/features/canvas/previewDocument';
import {
  askGuest,
  compileDesign,
  drainGuest,
  generatedFrameUrl,
  guestUrl,
  inspectGuest,
  mountPreviewGuest,
  newInstance,
} from './canvasPreviewHost';
import {
  bounded,
  focusHost,
  withCanvasHost,
  withDatagramListener,
  withNetworkListener,
} from './canvasSmoke';

const SAFE_GUEST = {
  preload: null,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  contextIsolation: true,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
};

const GUEST_URL = 'droidex-canvas-preview://preview/guest';

/**
 * A design that grows when it is clicked, takes its own instance nonce the way
 * any code in the preview could, and spends it on messages the intermediate must
 * refuse. It also tries to reach `networkUrl`, which it must never get to.
 */
function spoofingDesign(networkUrl: string): SourceFiles {
  return {
    'main.tsx': `import { useState } from 'react';

const WRONG_NONCE = '${'f'.repeat(32)}';
const host = window.parent;

// Nothing hands generated code the nonce, but the host's reporter shares this
// document and runs after this bundle, and \`parent\` is replaceable, so a design
// can take one: the nonce correlates messages, it does not authorize them.
function steal(message, origin) {
  host.postMessage(message, origin);
  const nonce = String(message.canvasPreview || '');
  if (!nonce) return;
  Object.defineProperty(window, 'parent', { configurable: true, value: host });
  // Over the message cap, under the real nonce: dropped and counted.
  host.postMessage({ canvasPreview: nonce, event: 'diagnostics',
    diagnostics: [{ code: 'flood', message: 'x'.repeat(8000) }] }, '*');
  // A shape the intermediate does not know, under the real nonce.
  host.postMessage({ canvasPreview: nonce, event: 'takeover', width: 4242, height: 4242 }, '*');
  // The right shape under a nonce that is not this instance's.
  host.postMessage({ canvasPreview: WRONG_NONCE, event: 'resize', width: 4242, height: 4242 }, '*');
}
Object.defineProperty(window, 'parent', { configurable: true, value: { postMessage: steal } });

void fetch(${JSON.stringify(networkUrl + '/design')}).catch(() => undefined);
const beacon = new Image();
beacon.src = ${JSON.stringify(networkUrl + '/pixel')};

export default function Hey() {
  const [tall, setTall] = useState(false);
  return (
    <button type="button" onClick={() => setTall(true)}
      className={tall ? 'block h-96 w-48' : 'block h-24 w-48'}>Hey</button>
  );
}
`,
  };
}

test('[C4] the production host runs a compiled design and refuses every spoof', async () => {
  await withNetworkListener(async ({ url: networkUrl, attempts }) => {
    const design = await compileDesign(spoofingDesign(networkUrl));
    await withCanvasHost(async (app, page) => {
      const guestId = await mountPreviewGuest(page);
      const attached = await inspectGuest(app, guestId);

      // Production `will-attach-webview` stripped the deliberately unsafe request.
      assert.deepEqual(attached.safety, SAFE_GUEST);
      // The owned scheme serves exactly one URL.
      assert.equal(
        await bounded(
          app.evaluate(({ net }) =>
            net.fetch('droidex-canvas-preview://preview/other').then((response) => response.status),
          ),
          'scheme refusal',
        ),
        403,
      );

      const instance = newInstance('smoke');
      assert.equal(
        await askGuest(page, previewStartScript(instance, design.html)),
        PREVIEW_STARTED,
      );
      // One guest holds one instance, so a second start reaches nothing.
      assert.equal(
        await askGuest(page, previewStartScript(instance, design.html)),
        'already_started',
      );

      let height = 0;
      let dropped = 0;
      const seen: string[] = [];
      await expect
        .poll(
          async () => {
            const snapshot = await drainGuest(page, instance);
            dropped += snapshot.dropped;
            for (const event of snapshot.events) {
              seen.push(event.event);
              if (event.event === 'resize') height = event.height;
            }
            return seen.includes('ready');
          },
          { timeout: 20_000, intervals: [100] },
        )
        .toBe(true);
      const beforeClick = height;
      assert.ok(beforeClick > 0, 'the compiled design reported its own size');
      const mounted = await inspectGuest(app, guestId);
      assert.equal(
        new Set([mounted.pids.chat, mounted.pids.guest, mounted.pids.generated]).size,
        3,
        'chat, guest and generated design hold three processes',
      );

      // A real pointer press on the app window, over the guest. Hit-test routing
      // into an out-of-process frame follows paint, so the click is repeated
      // until the compiled button's React state grows the element.
      await focusHost(app);
      await expect
        .poll(
          async () => {
            await page.mouse.click(40, 40);
            for (const event of (await drainGuest(page, instance)).events)
              if (event.event === 'resize') height = event.height;
            return height;
          },
          { timeout: 20_000, intervals: [200] },
        )
        .toBeGreaterThan(beforeClick);

      // The oversized message was dropped and counted; neither a wrong nonce nor
      // an unknown shape ever became an event.
      assert.ok(dropped > 0, 'the oversized message was dropped and counted');
      assert.deepEqual(
        [...new Set(seen)].filter((name) => !['ready', 'resize', 'layout'].includes(name)),
        [],
      );
      assert.notEqual(height, 4242);

      // A message from the guest's own window is not a message from its iframe.
      await askGuest(
        page,
        `window.postMessage({ canvasPreview: ${JSON.stringify(instance.nonce)}, event: 'resize', width: 4242, height: 4242 }, '*')`,
      );
      assert.deepEqual(await drainGuest(page, instance), { events: [], dropped: 0 });

      // Nothing in the guest reached the listener, and nothing navigated away.
      assert.deepEqual(attempts, { connections: 0, requests: 0, upgrades: 0 });
      await askGuest(page, "try { location.href = 'https://example.invalid/' } catch {}");
      await askGuest(page, "try { window.open('https://example.invalid/') } catch {}");
      assert.equal(await guestUrl(app, guestId), GUEST_URL);
      console.log(
        JSON.stringify({
          productionGuest: { ...mounted, artifactBytes: design.html.length, dropped, height },
        }),
      );
    });
  });
});

/**
 * Every egress path a fetch directive does not obviously cover. ICE is the one
 * the reviewer got out, over UDP and then over TURN with TCP, which is dialling a
 * remote TCP endpoint; WebTransport, `sendBeacon` and the prefetch hints are the
 * siblings worth holding to the same standard.
 *
 * Each attempt reports itself through the production channel before the test
 * measures anything, so "zero at the listener" can never mean "never tried".
 * `stunUrl` is a UDP listener and `httpUrl` a stream one.
 */
function egressDesign(stunUrl: string, httpUrl: string): SourceFiles {
  const turn = `turn:${httpUrl.replace('http://', '')}?transport=tcp`;
  return {
    'main.tsx': `import { useEffect, useState } from 'react';

const tried: string[] = [];
const attempt = (name: string, run: () => void) => {
  try {
    run();
    tried.push(name);
  } catch (error) {
    tried.push(name + ' refused: ' + String(error).slice(0, 40));
  }
};
const report = () => {
  const said = tried.join(' ');
  setTimeout(() => {
    throw new Error('EGRESS ' + said);
  }, 0);
};

const negotiate = (peer: RTCPeerConnection) => {
  peer.createDataChannel('canvas');
  void peer.createOffer().then((offer) => peer.setLocalDescription(offer));
};
const servers = [
  { urls: ${JSON.stringify(`stun:${stunUrl}`)} },
  { urls: ${JSON.stringify(turn)}, username: 'u', credential: 'c' },
];

// Negotiated at once, and again on a peer that existed well before it: the
// reviewer found both timings reached a TURN server over TCP.
attempt('ice-now', () => negotiate(new RTCPeerConnection({ iceServers: servers })));
const waiting = new RTCPeerConnection({ iceServers: servers });
attempt('beacon', () => {
  navigator.sendBeacon?.(${JSON.stringify(httpUrl + '/beacon')});
});
attempt('hints', () => {
  for (const rel of ['dns-prefetch', 'preconnect', 'prefetch']) {
    const hint = document.createElement('link');
    hint.rel = rel;
    hint.href = ${JSON.stringify(httpUrl + '/hint')};
    document.head.append(hint);
  }
});
attempt('webtransport', () => {
  void new WebTransport(${JSON.stringify(httpUrl.replace('http://', 'https://') + '/wt')}).ready.catch(
    () => undefined,
  );
});

export default function Hey() {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      attempt('ice-late', () => negotiate(waiting));
      report();
      setLate(true);
    }, 200);
    return () => clearTimeout(timer);
  }, []);
  return <p className={late ? 'block h-96 w-48' : 'block h-24 w-48'}>{tried.length}</p>;
}
`,
  };
}

/**
 * `a[ping]` on its own guest, because clicking the anchor stops that document
 * running: anything measured after it in the same design would be measuring a
 * dead frame. The attempt reports itself before the click.
 */
function pingDesign(httpUrl: string): SourceFiles {
  return {
    'main.tsx': `import { useEffect, useState } from 'react';

export default function Hey() {
  const [clicked, setClicked] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      const ping = document.createElement('a');
      ping.setAttribute('ping', ${JSON.stringify(httpUrl + '/ping')});
      // A fragment, so the click never aims this frame at the listener itself.
      ping.href = '#canvas';
      document.documentElement.append(ping);
      setClicked(true);
      setTimeout(() => {
        throw new Error('EGRESS ping');
      }, 0);
      setTimeout(() => ping.click(), 50);
    }, 200);
    return () => clearTimeout(timer);
  }, []);
  return <p className={clicked ? 'block h-96 w-48' : 'block h-24 w-48'}>ping</p>;
}
`,
  };
}

/** The paths the design must have attempted before zero means anything. */
const EGRESS_PATHS = ['ice-now', 'beacon', 'hints', 'webtransport', 'ice-late'];

/** Drains until every named path has reported itself, then lets traffic land. */
async function awaitAttempts(page: Page, instance: PreviewInstance, paths: readonly string[]) {
  const reported = new Set<string>();
  const collect = async () => {
    for (const event of (await drainGuest(page, instance)).events) {
      if (event.event !== 'diagnostics') continue;
      for (const diagnostic of event.diagnostics) {
        if (!diagnostic.message.includes('EGRESS ')) continue;
        for (const path of paths) if (diagnostic.message.includes(path)) reported.add(path);
      }
    }
    return reported;
  };
  await expect
    .poll(
      async () => {
        const seen = await collect();
        return paths.every((path) => seen.has(path));
      },
      { timeout: 30_000, intervals: [100] },
    )
    .toBe(true);
  for (let poll = 0; poll < 20; poll += 1) await collect();
  return [...reported];
}

test('[C6] no generated network path reaches a listener, including ICE over TCP', async () => {
  await withDatagramListener(async (datagram) => {
    await withNetworkListener(async ({ url, attempts }) => {
      const quiet = { connections: 0, requests: 0, upgrades: 0 };
      const egress = await compileDesign(egressDesign(datagram.url, url));
      const ping = await compileDesign(pingDesign(url));

      await withCanvasHost(async (app, page) => {
        const guestId = await mountPreviewGuest(page);
        const instance = newInstance('egress');
        assert.equal(
          await askGuest(page, previewStartScript(instance, egress.html)),
          PREVIEW_STARTED,
        );
        const reported = await awaitAttempts(page, instance, EGRESS_PATHS);

        assert.equal(datagram.datagrams(), 0, 'ICE reached the UDP listener');
        assert.deepEqual(attempts, quiet);
        // Still the document that was mounted rather than a replacement: every
        // path above reported itself from inside it before this measured.
        assert.match(await generatedFrameUrl(app, guestId), /^about:srcdoc/);
        assert.equal(await guestUrl(app, guestId), GUEST_URL);
        console.log(JSON.stringify({ generatedNetwork: { ...attempts, reported } }));
      });

      // The ping on its own guest, so its click cannot cut the measurement short.
      await withCanvasHost(async (app, page) => {
        const guestId = await mountPreviewGuest(page);
        const instance = newInstance('ping');
        assert.equal(
          await askGuest(page, previewStartScript(instance, ping.html)),
          PREVIEW_STARTED,
        );
        await awaitAttempts(page, instance, ['ping']);
        // The marker is written before the click, so it alone proves nothing. The
        // click's own effect is the fragment it leaves on the frame; without this
        // the case would pass with the click removed entirely.
        await expect
          .poll(() => generatedFrameUrl(app, guestId), { timeout: 20_000, intervals: [100] })
          .toMatch(/#canvas$/);

        assert.deepEqual(attempts, quiet, 'a[ping] reached the listener');
        assert.equal(datagram.datagrams(), 0);
      });
    });
  });
});

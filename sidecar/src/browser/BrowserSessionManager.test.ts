import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  BrowserSessionManager,
  type BrowserRuntime,
  type BrowserSessionManagerOptions,
} from './BrowserSessionManager.js';
import type { BrowserViewport } from '@droidex/protocol';
import type { BrowserState, BrowserTarget } from './types.js';

const dataDir = mkdtempSync(join(tmpdir(), 'droid-browser-test-'));

function createManager(options: BrowserSessionManagerOptions = {}): BrowserSessionManager {
  return new BrowserSessionManager({
    browserDataDir: dataDir,
    runtimeFactory: (_id, viewport) => new FakeRuntime(viewport),
    ...options,
  });
}

class FakeRuntime implements BrowserRuntime {
  readonly handOvers: boolean[] = [];
  clicks: BrowserTarget[] = [];
  viewport: BrowserViewport;
  openedUrls: string[] = [];
  reloads = 0;

  constructor(viewport: BrowserViewport) {
    this.viewport = viewport;
  }

  async open(url: string) {
    this.openedUrls.push(url);
    return this.result(url);
  }

  async reload() {
    this.reloads += 1;
    return this.result('https://example.com/reloaded');
  }

  async goBack() {
    return this.result('https://example.com/back');
  }

  async goForward() {
    return this.result('https://example.com/forward');
  }

  async setViewport(viewport: BrowserViewport): Promise<void> {
    this.viewport = viewport;
  }

  async screenshot() {
    return {
      image: Buffer.from('screenshot').toString('base64'),
      mimeType: 'image/jpeg' as const,
      text: 'Screenshot of the viewport',
    };
  }

  async readText() {
    return '# Page';
  }

  async wait() {
    return this.result();
  }

  async setColorScheme() {}

  async evaluate() {
    return this.result('https://example.com/');
  }

  async awaitViewport() {
    return this.result();
  }

  private result(url?: string) {
    return { snapshot: this.stateSnapshot(url), text: '[Droid Control · page]' };
  }

  private stateSnapshot(url = 'http://127.0.0.1:1420/') {
    return {
      url,
      title: 'Droid Control',
      scroll: { x: 0, y: 0 },
    };
  }

  async readPage() {
    return '- button "Save" [ref=e1]';
  }

  async find() {
    return { text: '- button "Save" [ref=e1]', matches: 1 };
  }

  async drag() {
    return this.result();
  }

  async changes() {
    return '';
  }

  async click(target: BrowserTarget) {
    this.clicks.push(target);
    return this.result();
  }

  async hover() {
    return this.result();
  }

  async fill() {
    return this.result();
  }
  async type() {
    return this.result();
  }
  async press() {
    return this.result();
  }
  async scroll() {
    return this.result();
  }
  async inspect() {
    return {
      selector: 'button',
      tagName: 'button',
      attributes: {},
      styles: {},
      box: { x: 10, y: 20, width: 80, height: 30 },
      html: '<button>Save</button>',
    };
  }
  async handOver(userControl: boolean) {
    this.handOvers.push(userControl);
    return { url: 'https://example.com/where-the-user-went' };
  }
  async network() {
    return [];
  }
  async console() {
    return [];
  }
  async close(): Promise<void> {}
}

/** A manager with one page open in session m1, and the runtime behind it. */
async function opened(options: BrowserSessionManagerOptions = {}) {
  let runtime!: FakeRuntime;
  const manager = createManager({
    runtimeFactory: (_id, viewport) => {
      runtime = new FakeRuntime(viewport);
      return runtime;
    },
    ...options,
  });
  await manager.open({ appSessionId: 'm1', url: 'http://127.0.0.1:1420/' });
  return { manager, runtime };
}

function recordUpdates(updates: BrowserState[]): BrowserSessionManagerOptions['emit'] {
  return (event) => {
    if (event.type === 'browser.updated') updates.push(event.state);
  };
}

test('restore takes up a kept browser under its id and page, and leaves an open one alone', async () => {
  const updates: BrowserState[] = [];
  const runtimes = new Map<string, FakeRuntime>();
  const manager = createManager({
    emit: recordUpdates(updates),
    runtimeFactory: (id, viewport) => {
      const runtime = new FakeRuntime(viewport);
      runtimes.set(id, runtime);
      return runtime;
    },
  });
  const { state: open } = await manager.open({ appSessionId: 'm1', url: 'https://example.com' });
  const updateCount = updates.length;
  const viewport = { width: 900, height: 700, deviceScaleFactor: 2 };

  manager.restore([
    {
      appSessionId: 'm1',
      browserSessionId: 'kept-1',
      url: 'https://old.example',
      viewport,
      viewportMode: 'fit',
    },
    {
      appSessionId: 'm2',
      browserSessionId: 'kept-2',
      url: 'https://kept.example/',
      viewport,
      viewportMode: 'tablet',
    },
  ]);

  assert.deepEqual(manager.state('m1'), open);
  assert.equal(manager.state('m2')?.browserSessionId, 'kept-2');
  assert.equal(manager.state('m2')?.url, 'https://kept.example/');
  assert.equal(manager.state('m2')?.viewportMode, 'tablet');
  assert.deepEqual(runtimes.get('kept-2')?.openedUrls, []);
  assert.equal(updates.length, updateCount);
  await manager.reload('m2');
  assert.equal(runtimes.get('kept-2')?.reloads, 1);

  const closing = manager.close('m2');
  manager.restore([
    {
      appSessionId: 'm2',
      browserSessionId: 'kept-2',
      url: 'https://kept.example/',
      viewport,
      viewportMode: 'tablet',
    },
  ]);
  await closing;
  assert.equal(manager.hasSession('m2'), false);
});

test('while the user has the page its agent can neither use nor see it, and the user still can', async () => {
  const updates: BrowserState[] = [];
  const { manager, runtime } = await opened({ emit: recordUpdates(updates) });
  await manager.setUserControl('m1', true);
  const taken = updates.at(-1);
  assert.equal(taken?.userControl, true);
  assert.equal(taken.url, 'https://example.com/where-the-user-went');

  const refused = /The user has taken control of this browser/;
  await assert.rejects(manager.click({ appSessionId: 'm1', ref: 'e1' }), refused);
  await assert.rejects(async () => manager.readPage('m1'), refused);
  assert.throws(() => manager.designContext('m1'), refused);
  const own = { appSessionId: 'm1', url: 'https://example.org/', confirm: false };
  await assert.rejects(manager.open(own), refused);
  await assert.rejects(manager.reload('m1', { confirm: false }), refused);
  assert.equal(runtime.reloads, 0);
  await manager.reload('m1');
  assert.equal(runtime.reloads, 1);

  await manager.setUserControl('m1', false);
  await manager.click({ appSessionId: 'm1', ref: 'e1' });
  assert.deepEqual(runtime.clicks, [{ ref: 'e1' }]);
  assert.deepEqual(runtime.handOvers, [true, false]);
});

test('a page the user had taken is still theirs when the sidecar takes it up again', async () => {
  let runtime!: FakeRuntime;
  const manager = createManager({
    runtimeFactory: (_id, viewport) => (runtime = new FakeRuntime(viewport)),
  });
  manager.restore([
    {
      appSessionId: 'm1',
      browserSessionId: 'kept-1',
      url: 'https://kept.example/',
      viewport: { width: 1440, height: 900, deviceScaleFactor: 2 },
      viewportMode: 'fit',
      userControl: true,
    },
  ]);
  await assert.rejects(async () => manager.readPage('m1'), /The user has taken control/);
  assert.deepEqual(runtime.handOvers, [true]);
});

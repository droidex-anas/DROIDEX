const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const {
  buildPtyEnv,
  createTerminalManager,
  defaultShell,
  MAX_COLS,
  MAX_REPLAY_BYTES,
  MAX_ROWS,
} = require('./terminal.cjs');

function fixture(options = {}) {
  const instances = [];
  const manager = createTerminalManager({
    ...(options.acquireAdmission ? { acquireAdmission: options.acquireAdmission } : {}),
    platform: 'darwin',
    randomId: (() => {
      let id = 0;
      return () => `terminal-${++id}`;
    })(),
    fsp: options.fsp ?? {
      stat: async () => ({ isDirectory: () => true }),
      realpath: async (cwd) => `/real${cwd}`,
    },
    setTimeout: options.setTimeout,
    clearTimeout: options.clearTimeout,
    exitRetentionMs: options.exitRetentionMs,
    defaultCwd: options.defaultCwd,
    listChildPids: options.listChildPids,
    resolveShell: () => ({ file: '/bin/zsh', args: ['-l'] }),
    buildEnv: () => ({ TERM: 'xterm-256color' }),
    loadPty: () => ({
      spawn(file, args, spawnOptions) {
        options.onSpawn?.();
        if (options.spawnError) throw options.spawnError;
        let dataHandler = () => {};
        let exitHandler = () => {};
        const instance = {
          file,
          args,
          options: spawnOptions,
          writes: [],
          resizes: [],
          killed: false,
          pid: 4242,
          onData(handler) {
            dataHandler = handler;
          },
          onExit(handler) {
            exitHandler = handler;
          },
          write(data) {
            this.writes.push(data);
          },
          resize(cols, rows) {
            this.resizes.push([cols, rows]);
          },
          kill() {
            this.killed = true;
          },
          emitData(data) {
            dataHandler(data);
          },
          emitExit(exitCode = 0, signal = 0) {
            exitHandler({ exitCode, signal });
          },
        };
        instances.push(instance);
        return instance;
      },
    }),
  });
  return { manager, instances };
}

// Retention timers the test fires by hand by calling the collected callbacks.
function manualRetention(cleanups) {
  return {
    setTimeout: (callback) => {
      cleanups.push(callback);
      return { unref() {} };
    },
    clearTimeout: () => {},
  };
}

test('terminal manager keeps a PTY alive until explicit kill and then retains nothing', async () => {
  const cleanups = [];
  const { manager, instances } = fixture({
    ...manualRetention(cleanups),
    exitRetentionMs: 10,
  });
  const terminal = await manager.create({
    appSessionId: 'session-1',
    cwd: '/repo',
    cols: 100,
    rows: 30,
  });
  assert.equal(terminal.cwd, '/real/repo');
  manager.write(terminal.id, 'echo test\r');
  manager.resize(terminal.id, 120, 40);
  assert.deepEqual(instances[0].writes, ['echo test\r']);
  assert.deepEqual(instances[0].resizes, [[120, 40]]);
  assert.equal(manager.list().length, 1);

  manager.kill(terminal.id);
  assert.equal(instances[0].killed, true);
  assert.equal(manager.list().length, 0);
  // The PTY's own exit after an explicit kill must not schedule retention.
  instances[0].emitExit();
  assert.equal(cleanups.length, 0);
  assert.equal(manager.list().length, 0);
});

test('terminal manager opens a folderless chat in its configured runtime directory', async () => {
  const { manager, instances } = fixture({ defaultCwd: () => '/droidex/chats' });

  const terminal = await manager.create({ appSessionId: 'chat-1', cwd: '' });

  assert.equal(terminal.cwd, '/real/droidex/chats');
  assert.equal(instances[0].options.cwd, '/real/droidex/chats');
});

test('terminal manager spawns nothing for a cwd that is missing or not a directory', async () => {
  const cases = [
    ['', { stat: async () => ({ isDirectory: () => true }) }, /cwd is required/],
    [
      '/nope',
      {
        stat: async () => {
          throw new Error('ENOENT');
        },
      },
      /does not exist/,
    ],
    ['/a-file', { stat: async () => ({ isDirectory: () => false }) }, /not a directory/],
  ];
  for (const [cwd, fsp, error] of cases) {
    const { manager, instances } = fixture({ fsp });
    await assert.rejects(() => manager.create({ appSessionId: 's1', cwd }), error);
    assert.equal(instances.length, 0, cwd);
  }
});

test('defaultShell prefers $SHELL as a login shell and pwsh only when SHELL names it on Windows', () => {
  const cases = [
    ['darwin', { SHELL: '/bin/fish' }, { file: '/bin/fish', args: ['-l'] }],
    ['darwin', {}, { file: '/bin/zsh', args: ['-l'] }],
    ['linux', {}, { file: '/bin/bash', args: ['-l'] }],
    [
      'win32',
      { SHELL: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe' },
      { file: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', args: ['-NoLogo'] },
    ],
    ['win32', { SHELL: '/bin/bash', COMSPEC: 'C:\\cmd.exe' }, { file: 'C:\\cmd.exe', args: [] }],
    ['win32', {}, { file: 'cmd.exe', args: [] }],
  ];
  for (const [platform, env, shell] of cases) {
    assert.deepEqual(defaultShell(platform, env), shell, `${platform} ${JSON.stringify(env)}`);
  }
});

test('terminal manager caps dimensions and keeps the last size for unusable ones', async () => {
  const { manager, instances } = fixture();
  const terminal = await manager.create({
    appSessionId: 'session-1',
    cwd: '/repo',
    cols: Number.MAX_SAFE_INTEGER,
    rows: Number.MAX_SAFE_INTEGER,
  });

  assert.equal(terminal.cols, MAX_COLS);
  assert.equal(terminal.rows, MAX_ROWS);

  manager.resize(terminal.id, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  manager.resize(terminal.id, 0, Number.NaN);
  assert.deepEqual(instances[0].resizes, [
    [MAX_COLS, MAX_ROWS],
    [MAX_COLS, MAX_ROWS],
  ]);
});

test('terminal manager enforces per-session and global limits', async () => {
  const { manager } = fixture();
  for (let index = 0; index < 4; index += 1) {
    await manager.create({ appSessionId: 'session-1', cwd: '/repo' });
  }
  await assert.rejects(manager.create({ appSessionId: 'session-1', cwd: '/repo' }), /per session/);
  for (let index = 0; index < 4; index += 1) {
    await manager.create({ appSessionId: 'session-2', cwd: '/repo' });
  }
  await assert.rejects(manager.create({ appSessionId: 'session-3', cwd: '/repo' }), /global/);
});

test('concurrent terminal creation cannot exceed the per-session limit', async () => {
  let releaseValidation;
  const validationGate = new Promise((resolve) => {
    releaseValidation = resolve;
  });
  const { manager } = fixture({
    fsp: {
      stat: async () => {
        await validationGate;
        return { isDirectory: () => true };
      },
      realpath: async (cwd) => `/real${cwd}`,
    },
  });
  const creations = Array.from({ length: 6 }, () =>
    manager.create({ appSessionId: 'session-1', cwd: '/repo' }),
  );

  releaseValidation();
  const results = await Promise.allSettled(creations);

  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 4);
  assert.equal(results.filter((result) => result.status === 'rejected').length, 2);
  assert.equal(manager.list().length, 4);
});

test('exited terminals are reclaimed after the retention window', async () => {
  const cleanups = [];
  const { manager, instances } = fixture({
    ...manualRetention(cleanups),
    exitRetentionMs: 10,
  });
  const exited = [];
  for (let index = 0; index < 4; index += 1) {
    exited.push(await manager.create({ appSessionId: 'session-1', cwd: '/repo' }));
    instances[index].emitExit();
  }

  await assert.rejects(manager.create({ appSessionId: 'session-1', cwd: '/repo' }), /per session/);

  for (const cleanup of cleanups) cleanup();
  assert.equal(manager.list().length, 0);
  await manager.create({ appSessionId: 'session-1', cwd: '/repo' });
});

test('replay trimming preserves complete UTF-8 characters', async () => {
  const { manager, instances } = fixture();
  const terminal = await manager.create({ appSessionId: 'session-1', cwd: '/repo' });
  instances[0].emitData(`🙂${'a'.repeat(MAX_REPLAY_BYTES - 2)}`);
  const events = [];

  manager.subscribe(terminal.id, (event) => events.push(event));

  assert.equal(events[0].kind, 'replay');
  assert.equal(events[0].data.startsWith('\uFFFD'), false);
  assert.equal(events[0].data, 'a'.repeat(MAX_REPLAY_BYTES - 2));
  assert.equal(events[0].droppedBytes, 4);
});

test('replaySince owns window arithmetic at every offset boundary', async () => {
  const { manager, instances } = fixture();
  const terminal = await manager.create({ appSessionId: 'session-1', cwd: '/repo' });
  const overflow = 32;
  instances[0].emitData('x'.repeat(MAX_REPLAY_BYTES + overflow));
  const emitted = MAX_REPLAY_BYTES + overflow;
  const windowStart = overflow;

  const beforeWindow = manager.replaySince(terminal.id, 10);
  assert.equal(beforeWindow.truncated, true);
  assert.equal(beforeWindow.droppedBytes, windowStart - 10);
  assert.equal(Buffer.byteLength(beforeWindow.data), MAX_REPLAY_BYTES);
  assert.equal(beforeWindow.byteOffset, emitted);
  assert.equal(beforeWindow.totalEmittedBytes, emitted);

  const atStart = manager.replaySince(terminal.id, windowStart);
  assert.equal(atStart.truncated, false);
  assert.equal(atStart.droppedBytes, 0);
  assert.equal(Buffer.byteLength(atStart.data), MAX_REPLAY_BYTES);
  assert.equal(atStart.data, 'x'.repeat(MAX_REPLAY_BYTES));

  const midOffset = windowStart + 100;
  const midWindow = manager.replaySince(terminal.id, midOffset);
  assert.equal(midWindow.truncated, false);
  assert.equal(midWindow.droppedBytes, 0);
  assert.equal(Buffer.byteLength(midWindow.data), MAX_REPLAY_BYTES - 100);
  assert.equal(midWindow.data, 'x'.repeat(MAX_REPLAY_BYTES - 100));

  const atHead = manager.replaySince(terminal.id, emitted);
  assert.equal(atHead.data, '');
  assert.equal(atHead.truncated, false);
  assert.equal(atHead.droppedBytes, 0);
  assert.equal(atHead.byteOffset, emitted);

  const fromOrigin = manager.replaySince(terminal.id, 0);
  const subscribed = [];
  manager.subscribe(terminal.id, (event) => subscribed.push(event));
  assert.equal(subscribed[0].kind, 'replay');
  assert.equal(subscribed[0].data, fromOrigin.data);
  assert.equal(subscribed[0].droppedBytes, fromOrigin.droppedBytes);
  assert.equal(subscribed[0].truncated, fromOrigin.truncated);
  assert.equal(subscribed[0].sequence, fromOrigin.sequence);
});

test('replay matches live bytes through wraps, explicit UTF-8 trimming, and exit', async () => {
  const { manager, instances } = fixture();
  const terminal = await manager.create({ appSessionId: 'session-1', cwd: '/repo' });
  const live = [];
  manager.subscribe(terminal.id, (event) => {
    if (event.kind === 'data') live.push(Buffer.from(event.data));
  });
  instances[0].emitData('x'.repeat(MAX_REPLAY_BYTES - 1));
  for (let i = 0; i < 80; i += 1) instances[0].emitData(`🙂é${'z'.repeat(65531)}`);
  const emitted = Buffer.concat(live);
  const replay = manager.replaySince(terminal.id, 0);
  let start = emitted.length - MAX_REPLAY_BYTES;
  while ((emitted[start] & 0xc0) === 0x80) start += 1;
  assert.equal(replay.data, emitted.subarray(start).toString('utf8'));
  assert.equal(replay.droppedBytes, start);
  assert.equal(replay.truncated, true);
  for (const offset of [0, start - 1, start, start + 1, start + 97, emitted.length]) {
    const fromOffset = manager.replaySince(terminal.id, offset);
    assert.equal(fromOffset.data, emitted.subarray(Math.max(start, offset)).toString('utf8'));
    assert.equal(fromOffset.droppedBytes, Math.max(0, start - offset));
    assert.equal(fromOffset.truncated, offset < start);
  }
  instances[0].emitData('🙂é');
  assert.equal(manager.trimReplay(5), 1);
  assert.equal(manager.replaySince(terminal.id, 0).data, 'é');
  instances[0].emitData(`🙂${'q'.repeat(MAX_REPLAY_BYTES + 1)}é`);
  instances[0].emitExit();
  const late = [];
  manager.subscribe(terminal.id, (event) => late.push(event));
  assert.equal(late[0].data, `${'q'.repeat(MAX_REPLAY_BYTES - 2)}é`);
  assert.equal(late[0].byteOffset, emitted.length + 6 + MAX_REPLAY_BYTES + 7);
  assert.equal(late[1].kind, 'exit');
  manager.kill(terminal.id);
});

test('terminal manager releases capacity when node-pty fails to load', async () => {
  const manager = createTerminalManager({
    platform: 'darwin',
    randomId: (() => {
      let id = 0;
      return () => `failed-terminal-${++id}`;
    })(),
    fsp: {
      stat: async () => ({ isDirectory: () => true }),
      realpath: async (cwd) => cwd,
    },
    resolveShell: () => ({ file: '/bin/zsh', args: ['-l'] }),
    loadPty: () => {
      throw new Error('node-pty unavailable');
    },
  });

  for (let attempt = 0; attempt < 9; attempt += 1) {
    await assert.rejects(
      manager.create({ appSessionId: 'session-1', cwd: '/repo' }),
      /node-pty unavailable/,
    );
  }
  assert.equal(manager.list().length, 0);
});

test('an exited terminal drops its PTY immediately and keeps bounded replay for late subscribers', async () => {
  const cleanups = [];
  const { manager, instances } = fixture({
    ...manualRetention(cleanups),
    exitRetentionMs: 30_000,
  });
  const terminal = await manager.create({ appSessionId: 'session-1', cwd: '/repo' });
  instances[0].emitData('kept-for-replay');
  instances[0].emitExit(0, 0);

  assert.equal(instances[0].killed, true);
  assert.equal(manager.count(), 0);
  assert.equal(manager.countRetained(), 1);
  assert.equal(manager.summary(terminal.id).lastActivityAt > 0, true);

  const events = [];
  manager.subscribe(terminal.id, (event) => events.push(event));
  assert.equal(events[0].kind, 'replay');
  assert.equal(events[0].data, 'kept-for-replay');
  assert.equal(events[1].kind, 'exit');
  assert.equal(cleanups.length, 1);
});

test('memory pressure trims live replay without dropping the terminal', async () => {
  const { manager, instances } = fixture();
  const terminal = await manager.create({ appSessionId: 'session-1', cwd: '/repo' });
  instances[0].emitData('abcdefghijklmnopqrstuvwxyz');
  assert.equal(manager.trimReplay(8), 1);
  const replay = manager.replaySince(terminal.id, 0);
  assert.ok(Buffer.byteLength(replay.data) <= 8);
  assert.equal(manager.list().length, 1);
  assert.equal(manager.resourceCounts().live, 1);
});

test('hasChildren asks about the live shell pid and propagates a lookup failure', async () => {
  let lookup = async () => [];
  const calls = [];
  const { manager, instances } = fixture({
    listChildPids: (pid) => {
      calls.push(pid);
      return lookup(pid);
    },
  });
  const info = await manager.create({ appSessionId: 's1', cwd: '/w' });

  lookup = async (pid) => (pid === 4242 ? [5000] : []);
  assert.equal(await manager.hasChildren(info.id), true);
  assert.deepEqual(calls, [4242]);
  assert.equal(await manager.hasChildren('missing'), false);

  // The caller confirms with the user when the lookup itself fails.
  lookup = async () => {
    throw new Error('pgrep: not found');
  };
  await assert.rejects(() => manager.hasChildren(info.id), /pgrep/);

  // A shell that exits while pgrep runs has no children to protect.
  lookup = async () => {
    instances[0].emitExit(0, 0);
    return [5000];
  };
  assert.equal(await manager.hasChildren(info.id), false);
});

test('a spawned shell does not inherit the app-private variables', () => {
  const env = buildPtyEnv('darwin', {
    PATH: '/usr/bin',
    HOME: '/Users/someone',
    SHELL: '/bin/zsh',
    DROIDEX_USER_DATA_DIR: '/profile',
    DROIDEX_HISTORY_DIR: '/profile/history',
    BRIDGE_PORT: '1234',
    BRIDGE_TOKEN: 'secret',
    CANVAS_EXPORT_TOKEN: 'secret',
    BRIDGE_EXIT_ON_STDIN_CLOSE: '1',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_START_URL: 'http://localhost:5173',
    SIDECAR_ENTRY: '/sidecar/dist/index.js',
  });

  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/Users/someone',
    SHELL: '/bin/zsh',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
  });
});

// The main process and the sidecar each carry the list because they cannot
// import each other. This is what stops one copy drifting from the other.
test('both copies of the app-private key list are identical', () => {
  const keys = (file) => {
    const source = readFileSync(join(__dirname, file), 'utf8');
    const literal = /APP_ONLY_ENV_KEYS\s*(?::[^=]+)?=\s*\[([^\]]*)\]/.exec(source);
    assert.ok(literal, `no key list found in ${file}`);
    return literal[1].match(/'[^']+'/g).map((quoted) => quoted.slice(1, -1));
  };

  assert.deepEqual(keys('childEnv.cjs'), keys('../sidecar/src/childEnv.ts'));
});

test('terminal creation refuses denied admission without spawning or retaining a slot', async () => {
  const { manager, instances } = fixture({
    acquireAdmission: async () => {
      throw new Error('being removed');
    },
  });
  await assert.rejects(
    manager.create({ appSessionId: 'chat', cwd: '/repo/.worktrees/task/repo' }),
    /being removed/,
  );
  assert.equal(instances.length, 0);
  assert.equal(manager.count(), 0);
});

test('terminals outside the managed worktree shape never consult admission', async () => {
  const { manager, instances } = fixture({
    acquireAdmission: async () => {
      throw new Error('sidecar unavailable');
    },
  });
  await manager.create({ appSessionId: 'chat', cwd: '/repo' });
  assert.equal(instances.length, 1);
  for (const terminal of manager.list()) manager.kill(terminal.id);
});

test('terminal creation holds canonical cwd admission for the process lifetime', async () => {
  let held = false;
  let releases = 0;
  const { manager, instances } = fixture({
    onSpawn: () => assert.equal(held, true),
    acquireAdmission: async (cwd) => {
      assert.equal(cwd, '/real/repo/.worktrees/task/repo');
      held = true;
      return {
        requireCurrent() {
          assert.equal(held, true);
        },
        release() {
          held = false;
          releases++;
        },
      };
    },
  });
  const created = await manager.create({
    appSessionId: 'chat',
    cwd: '/repo/.worktrees/task/repo',
  });
  assert.equal(held, true, 'the fork-to-chdir window must stay fenced after spawn returns');
  instances[0].emitExit(0, 0);
  assert.equal(releases, 1);
  assert.equal(held, false);
  manager.kill(created.id);
  assert.equal(releases, 1, 'release is idempotent across exit and kill');
});

test('terminal creation releases admission immediately when spawn fails', async () => {
  let releases = 0;
  const { manager, instances } = fixture({
    spawnError: new Error('spawn failed'),
    acquireAdmission: async () => ({
      requireCurrent() {},
      release() {
        releases++;
      },
    }),
  });
  await assert.rejects(
    manager.create({ appSessionId: 'chat', cwd: '/repo/.worktrees/task/repo' }),
    /spawn failed/,
  );
  assert.equal(releases, 1);
  assert.equal(instances.length, 0);
  assert.equal(manager.count(), 0);
});

test('terminal creation releases a stale sidecar admission without spawning', async () => {
  let releases = 0;
  const { manager, instances } = fixture({
    acquireAdmission: async () => ({
      requireCurrent() {
        throw new Error('sidecar stopped');
      },
      release() {
        releases++;
      },
    }),
  });
  await assert.rejects(
    manager.create({ appSessionId: 'chat', cwd: '/repo/.worktrees/task/repo' }),
    /sidecar stopped/,
  );
  assert.equal(releases, 1);
  assert.equal(instances.length, 0);
  assert.equal(manager.count(), 0);
});

test('closing terminals during admission prevents a late spawn and releases its lease', async () => {
  let finishAdmission;
  let started;
  const acquiring = new Promise((resolve) => {
    started = resolve;
  });
  let releases = 0;
  const { manager, instances } = fixture({
    acquireAdmission: () => {
      started();
      return new Promise((resolve) => {
        finishAdmission = resolve;
      });
    },
  });
  const creating = manager.create({
    appSessionId: 'chat',
    cwd: '/repo/.worktrees/task/repo',
  });
  await acquiring;
  manager.closeAll();
  finishAdmission({
    requireCurrent() {},
    release() {
      releases++;
    },
  });
  await assert.rejects(creating, /cancelled/);
  assert.equal(instances.length, 0);
  assert.equal(manager.count(), 0);
  assert.equal(releases, 1);
});

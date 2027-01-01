// Local CLI for DROIDEX Link: `npm run link -- <up|down|check|<copy> <command>>`
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIR = process.env.DROIDEX_LINK_DIR ?? join(tmpdir(), 'droidex-link-local');
const COPIES = [
  { key: 'mac', name: 'Mac', kind: 'computer' },
  { key: 'linux', name: 'Linux', kind: 'computer' },
  { key: 'vm', name: 'VM', kind: 'worker' },
] as const;

interface NodeControl {
  pid: number;
  port: number;
  name: string;
  kind: 'computer' | 'worker';
  address: string;
  id: string;
}

interface ClusterState {
  dir: string;
  relay: { pid: number; port: number; url: string; delayMs: number };
  nodes: Record<string, NodeControl>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function readJsonIfExists<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForFile<T>(file: string, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const parsed = readJsonIfExists<T>(file);
    if (parsed) return parsed;
    await sleep(40);
  }
  throw new Error(`Timed out waiting for ${file}. Run "npm run link -- down" and try again.`);
}

function spawnDetached(script: string, args: string[], env: NodeJS.ProcessEnv): number {
  const child = spawn(process.execPath, ['--import', 'tsx', script, ...args], {
    detached: true,
    stdio: 'ignore',
    env,
  });
  child.unref();
  if (!child.pid) throw new Error(`Failed to start ${script}.`);
  return child.pid;
}

function recordPid(dir: string, pid: number): void {
  const pidFile = join(dir, 'pids.json');
  const pids = readJsonIfExists<number[]>(pidFile) ?? [];
  if (!pids.includes(pid)) {
    pids.push(pid);
    writeFileSync(pidFile, JSON.stringify(pids));
  }
}

async function stopCluster(dir: string): Promise<void> {
  const pids = new Set<number>(readJsonIfExists<number[]>(join(dir, 'pids.json')) ?? []);
  const relay = readJsonIfExists<{ pid?: number }>(join(dir, 'relay.json'));
  if (relay?.pid) pids.add(relay.pid);
  for (const copy of COPIES) {
    const ctrl = readJsonIfExists<{ pid?: number }>(join(dir, copy.key, 'control.json'));
    if (ctrl?.pid) pids.add(ctrl.pid);
  }
  for (const pid of pids) {
    if (isAlive(pid)) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
  }
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline && [...pids].some(isAlive)) {
    await sleep(40);
  }
  for (const pid of pids) {
    if (isAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
  rmSync(dir, { recursive: true, force: true });
}

async function startCluster(dir: string): Promise<ClusterState> {
  if (existsSync(join(dir, 'cluster.json'))) {
    const existing = readJsonIfExists<ClusterState>(join(dir, 'cluster.json'));
    if (existing && isAlive(existing.relay.pid)) {
      throw new Error(
        `Local link copies are already running in ${dir}. Run "npm run link -- down" first.`,
      );
    }
    await stopCluster(dir);
  }
  mkdirSync(dir, { recursive: true });
  const env = { ...process.env };
  const relayFile = join(dir, 'relay.json');
  const relayPid = spawnDetached(join(here, 'link-relay.ts'), [relayFile], env);
  recordPid(dir, relayPid);
  const relay = await waitForFile<ClusterState['relay']>(relayFile);

  const nodes: Record<string, NodeControl> = {};
  for (const copy of COPIES) {
    const copyDir = join(dir, copy.key);
    mkdirSync(copyDir, { recursive: true });
    const pid = spawnDetached(
      join(here, 'link-node.ts'),
      [copyDir, relay.url, copy.name, copy.kind],
      env,
    );
    recordPid(dir, pid);
  }
  for (const copy of COPIES) {
    nodes[copy.key] = await waitForFile<NodeControl>(join(dir, copy.key, 'control.json'));
  }

  const state: ClusterState = { dir, relay, nodes };
  writeFileSync(join(dir, 'cluster.json'), JSON.stringify(state, null, 2));
  return state;
}

function loadCluster(dir: string): ClusterState {
  const state = readJsonIfExists<ClusterState>(join(dir, 'cluster.json'));
  if (!state) {
    throw new Error('No local link copies are running. Start them with "npm run link -- up".');
  }
  return state;
}

async function rpc<T>(node: NodeControl, method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${node.port}${path}`, {
      method,
      ...(body !== undefined
        ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
        : {}),
    });
  } catch {
    throw new Error(
      `Cannot reach ${node.name}. It may have crashed; run "npm run link -- down" then "npm run link -- up".`,
    );
  }
  const data = (await response.json()) as T & { error?: string };
  if (!response.ok) {
    throw new Error(data.error ?? `${node.name} returned HTTP ${response.status}.`);
  }
  return data;
}

function resolveCopy(state: ClusterState, raw: string): NodeControl {
  const key = raw.trim().toLowerCase();
  const node = state.nodes[key];
  if (!node) {
    const names = Object.keys(state.nodes).join(', ');
    throw new Error(`Unknown copy "${raw}". Available copies: ${names}.`);
  }
  return node;
}

async function runCopyCommand(state: ClusterState, copyName: string, args: string[]): Promise<void> {
  const node = resolveCopy(state, copyName);
  const [cmd, a1, a2] = args;
  switch (cmd) {
    case 'pcs': {
      const data = await rpc<{
        me: NodeControl;
        peers: { name: string; kind: string; address: string; mayControl: boolean; remoteMayControl: boolean }[];
        pendingAllows: { pc: { name: string; address: string } }[];
      }>(node, 'GET', '/pcs');
      console.log(`${data.me.name} (${data.me.kind}, ${data.me.address}):`);
      if (data.peers.length === 0) {
        console.log('  No linked PCs yet. Create an invite with "invite worker" or "invite computer".');
      } else {
        for (const p of data.peers) {
          const ctrl =
            p.kind === 'computer'
              ? `mayControl=${p.mayControl ? 'on' : 'off'}`
              : 'worker (cannot control)';
          console.log(`  - ${p.name} (${p.kind}, ${p.address}, ${ctrl})`);
        }
      }
      if (data.pendingAllows.length > 0) {
        for (const pending of data.pendingAllows) {
          console.log(
            `  [pending Allow] ${pending.pc.name} (${pending.pc.address}) — run: npm run link -- ${copyName} allow ${pending.pc.name}`,
          );
        }
      }
      return;
    }
    case 'invite': {
      if (a1 !== 'worker' && a1 !== 'computer') {
        throw new Error(`Specify "worker" or "computer": npm run link -- ${copyName} invite worker|computer`);
      }
      const res = await rpc<{ link: string }>(node, 'POST', '/invite', { kind: a1 });
      console.log(res.link);
      return;
    }
    case 'join': {
      if (!a1) throw new Error(`Missing invite link: npm run link -- ${copyName} join <link>`);
      const res = await rpc<{ status: 'joined' | 'pending'; pc: { name: string }; message?: string }>(
        node,
        'POST',
        '/join',
        { link: a1 },
      );
      if (res.status === 'joined') {
        console.log(`${node.name} joined ${res.pc.name}.`);
      } else {
        console.log(
          `${res.message ?? `Waiting for ${res.pc.name} to allow ${node.name}.`} Run: npm run link -- ${res.pc.name.toLowerCase()} allow ${node.name}`,
        );
      }
      return;
    }
    case 'allow': {
      if (!a1) throw new Error(`Missing PC name: npm run link -- ${copyName} allow <name>`);
      const res = await rpc<{ pc: { name: string } }>(node, 'POST', '/allow', { name: a1 });
      console.log(`${node.name} allowed ${res.pc.name}. Both computers now share the signed list.`);
      return;
    }
    case 'remove': {
      if (!a1) throw new Error(`Missing PC name: npm run link -- ${copyName} remove <name>`);
      const res = await rpc<{ pc: { name: string } }>(node, 'POST', '/remove', { name: a1 });
      console.log(`${node.name} removed ${res.pc.name}. It can no longer connect or run calls.`);
      return;
    }
    case 'control': {
      if (!a1 || (a2 !== 'on' && a2 !== 'off')) {
        throw new Error(`Usage: npm run link -- ${copyName} control <name> on|off`);
      }
      const res = await rpc<{ pc: { name: string }; enabled: boolean }>(node, 'POST', '/control', {
        name: a1,
        enabled: a2 === 'on',
      });
      console.log(
        `${res.pc.name} control of ${node.name} is now ${res.enabled ? 'on' : 'off'}.`,
      );
      return;
    }
    case 'ping': {
      if (!a1) throw new Error(`Missing PC name: npm run link -- ${copyName} ping <name>`);
      const res = await rpc<{ pc: { name: string }; ms: number }>(node, 'POST', '/ping', { name: a1 });
      console.log(`pong from ${res.pc.name} in ${res.ms} ms`);
      return;
    }
    default:
      throw new Error(
        `Unknown command "${cmd ?? ''}". Try: pcs, invite worker|computer, join <link>, allow <name>, remove <name>, control <name> on|off, ping <name>.`,
      );
  }
}

async function expectRefused(label: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.log(`ok  ${label} -> refused (${msg})`);
    return;
  }
  throw new Error(`Expected refusal, but succeeded: ${label}`);
}

async function runCheck(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'droidex-link-check-'));
  try {
    const state = await startCluster(dir);
    const { mac, linux, vm } = state.nodes;
    console.log(
      `ok  started local relay (${state.relay.url}, delay=${state.relay.delayMs} ms each way), mac, linux, vm`,
    );

    // 1. Worker joins immediately with one-time link
    const workerInvite = await rpc<{ link: string }>(mac, 'POST', '/invite', { kind: 'worker' });
    const vmJoin = await rpc<{ status: string }>(vm, 'POST', '/join', { link: workerInvite.link });
    if (vmJoin.status !== 'joined') throw new Error(`Expected worker to join at once, got ${vmJoin.status}`);
    console.log('ok  vm joined mac immediately via one-time worker link');

    // 2. Used link is refused
    await expectRefused('reusing worker invite link', () =>
      rpc(linux, 'POST', '/join', { link: workerInvite.link }),
    );

    // 3. Mac pings VM (warm link then measure with gap past Tunnel's 50 ms batch timer)
    await rpc<{ ms: number }>(mac, 'POST', '/ping', { name: 'VM' });
    const pingSamples: number[] = [];
    for (let i = 0; i < 3; i++) {
      await sleep(120);
      const r = await rpc<{ ms: number }>(mac, 'POST', '/ping', { name: 'VM' });
      pingSamples.push(r.ms);
    }
    const medianMs = pingSamples.sort((a, b) => a - b)[1];
    console.log(
      `ok  mac ping vm: ${medianMs} ms median (${pingSamples.join(', ')} ms; DELAY_MS=${state.relay.delayMs})`,
    );

    // 4. Worker cannot call computer
    await expectRefused('vm ping mac (worker calling computer)', () =>
      rpc(vm, 'POST', '/ping', { name: 'Mac' }),
    );

    // 5. Computer joins with one-time link and waits for Allow
    const compInvite = await rpc<{ link: string }>(mac, 'POST', '/invite', { kind: 'computer' });
    const linuxJoin = await rpc<{ status: string }>(linux, 'POST', '/join', { link: compInvite.link });
    if (linuxJoin.status !== 'pending') {
      throw new Error(`Expected computer join to wait for Allow, got ${linuxJoin.status}`);
    }
    console.log('ok  linux join requested Allow on mac');

    // 6. Computer without Allow is refused
    await expectRefused('linux connecting to mac before Allow', () =>
      rpc(linux, 'POST', '/dial-raw', { address: mac.address, id: mac.id }),
    );

    // 7. Mac allows Linux -> both computers share the same signed list
    await rpc(mac, 'POST', '/allow', { name: 'Linux' });
    const macPcs = await rpc<{ peers: { name: string }[] }>(mac, 'GET', '/pcs');
    const linuxPcs = await rpc<{ peers: { name: string }[] }>(linux, 'GET', '/pcs');
    const macNames = macPcs.peers.map((p) => p.name).sort().join(',');
    const linuxNames = linuxPcs.peers.map((p) => p.name).sort().join(',');
    if (macNames !== 'Linux,VM' || linuxNames !== 'Mac,VM') {
      throw new Error(`List mismatch after Allow: mac=[${macNames}], linux=[${linuxNames}]`);
    }
    console.log(`ok  mac allowed linux; synced lists match (mac: ${macNames}; linux: ${linuxNames})`);

    // 8. Linux pings VM directly (Mac not in the middle)
    const linuxPingVm = await rpc<{ ms: number }>(linux, 'POST', '/ping', { name: 'VM' });
    console.log(`ok  linux ping vm directly: ${linuxPingVm.ms} ms`);

    // 9. REMOTE_DESKTOP_METHODS are refused over a link
    await expectRefused('linux calling terminalCreate over link', () =>
      rpc(linux, 'POST', '/call', { name: 'Mac', method: 'terminalCreate', args: {} }),
    );

    // 10. mayControl off refuses linux -> mac, keeps mac -> linux working, then turns back on
    await rpc(mac, 'POST', '/control', { name: 'Linux', enabled: false });
    await expectRefused('linux ping mac while mayControl is off', () =>
      rpc(linux, 'POST', '/ping', { name: 'Mac' }),
    );
    const macPingLinux = await rpc<{ ms: number }>(mac, 'POST', '/ping', { name: 'Linux' });
    console.log(`ok  mac ping linux still works while mac control linux is off (${macPingLinux.ms} ms)`);
    await rpc(mac, 'POST', '/control', { name: 'Linux', enabled: true });
    const linuxPingMac = await rpc<{ ms: number }>(linux, 'POST', '/ping', { name: 'Mac' });
    console.log(`ok  linux ping mac works again after control turned back on (${linuxPingMac.ms} ms)`);

    // 11. Remove VM -> VM is cut off and Linux learns the removal
    await rpc(mac, 'POST', '/remove', { name: 'VM' });
    await expectRefused('vm dialing mac after removal', () =>
      rpc(vm, 'POST', '/dial-raw', { address: mac.address, id: mac.id }),
    );
    const linuxAfter = await rpc<{ peers: { name: string }[] }>(linux, 'GET', '/pcs');
    if (linuxAfter.peers.some((p) => p.name === 'VM')) {
      throw new Error('Linux still lists VM after Mac removed it.');
    }
    console.log('ok  mac removed vm; vm refused and linux synced removal');

    console.log('ALL CHECKS PASSED');
  } finally {
    await stopCluster(dir);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [first, ...rest] = args;
  if (!first || first === 'help' || first === '--help') {
    console.log(
      [
        'Usage: npm run link -- <command>',
        '  up                             Start local relay, mac, linux, and vm',
        '  down                           Stop and remove all local copies and data',
        '  check                          Run full end-to-end verification and clean up',
        '  <copy> pcs                     List linked PCs on <copy> (mac, linux, vm)',
        '  <copy> invite worker|computer  Create a one-time 10-minute invite link',
        '  <copy> join <link>             Join another computer using an invite link',
        '  <copy> allow <name>            Allow a pending computer join request',
        '  <copy> remove <name>           Remove a PC from the signed list',
        '  <copy> control <name> on|off   Allow or block <name> from controlling <copy>',
        '  <copy> ping <name>             Ping another linked PC',
      ].join('\n'),
    );
    return;
  }

  if (first === 'up') {
    const state = await startCluster(DEFAULT_DIR);
    console.log(`Started local relay (${state.relay.url}) and copies: mac, linux, vm.`);
    console.log(`Data folder: ${state.dir}`);
    console.log('Next: npm run link -- mac invite worker');
    return;
  }

  if (first === 'down') {
    await stopCluster(DEFAULT_DIR);
    console.log('Stopped all local link copies and removed temporary data.');
    return;
  }

  if (first === 'check') {
    await runCheck();
    return;
  }

  const state = loadCluster(DEFAULT_DIR);
  await runCopyCommand(state, first, rest);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

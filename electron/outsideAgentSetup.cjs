// Puts DROIDEX's secret tools and chat tools into Claude Code's or Codex's own
// MCP settings, and takes them out again. Claude Code is set up through its own CLI, since
// running sessions rewrite ~/.claude.json; Codex reads its server list from
// config.toml, which is edited here. Either way the token ends up in plain
// text in the user's own config, readable by anything that runs as them.

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveExecutable, runFile } = require('./executable.cjs');
const { SecretsRefusal } = require('./secretsFile.cjs');

// Server name and endpoint path. The names are OUTSIDE_SECRETS_SERVER and
// OUTSIDE_CHATS_SERVER in packages/protocol/src/secrets.ts.
const SERVERS = [
  { name: 'droidex-secrets', path: '/mcp' },
  { name: 'droidex-chats', path: '/sessions' },
];

const CLAUDE_PATHS = [
  path.join(os.homedir(), '.local/bin/claude'),
  path.join(os.homedir(), '.claude/local/claude'),
  ...(process.platform === 'win32'
    ? [path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'npm/claude')]
    : ['/opt/homebrew/bin/claude', '/usr/local/bin/claude']),
];

async function claude(args) {
  const executable = await resolveExecutable({ binaryName: 'claude', commonPaths: CLAUDE_PATHS });
  if (!executable) throw new SecretsRefusal('Claude Code is not installed on this computer.');
  return runFile(executable, args, { cwd: os.homedir() });
}

function codexConfig() {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(home, 'config.toml');
}

// Every line of DROIDEX's tables and their subtables, up to the next table.
// The same header match is in sidecar/src/providers/codex/appServer.ts.
function withoutServers(toml) {
  const ours = SERVERS.map(
    ({ name }) => new RegExp(String.raw`^\s*\[\s*mcp_servers\s*\.\s*["']?${name}["']?\s*[.\]]`),
  );
  let skipping = false;
  return toml
    .split('\n')
    .filter((line) => {
      if (/^\s*\[/.test(line)) skipping = ours.some((header) => header.test(line));
      return !skipping;
    })
    .join('\n')
    .trimEnd();
}

// Written through a symlink, even one whose target does not exist yet, so a
// linked dotfile stays linked.
async function linkTarget(file) {
  try {
    return await fs.realpath(file);
  } catch {
    return fs.readlink(file).then(
      (target) => path.resolve(path.dirname(file), target),
      () => file,
    );
  }
}

async function editCodexConfig(change) {
  const file = await linkTarget(codexConfig());
  let current = '';
  try {
    current = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const next = change(withoutServers(current));
  if (next === current) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.droidex-tmp`;
  await fs.rm(temporary, { force: true });
  await fs.writeFile(temporary, next, { mode: 0o600, flag: 'wx' });
  await fs.rename(temporary, file);
}

async function install(harness, { origin, token }) {
  if (harness === 'claude') {
    for (const { name, path: endpoint } of SERVERS) {
      await claude(['mcp', 'remove', '--scope', 'user', name]);
      const added = await claude([
        'mcp',
        'add',
        '--scope',
        'user',
        '--transport',
        'http',
        name,
        `${origin}${endpoint}`,
        '--header',
        `Authorization: Bearer ${token}`,
      ]);
      if (added.code !== 0) {
        throw new SecretsRefusal(
          'Claude Code did not take the setting. Check that claude runs in your terminal.',
        );
      }
    }
    return;
  }
  const tables = SERVERS.flatMap(({ name, path: endpoint }) => [
    '',
    `[mcp_servers.${name}]`,
    `url = ${JSON.stringify(`${origin}${endpoint}`)}`,
    `http_headers = { Authorization = ${JSON.stringify(`Bearer ${token}`)} }`,
  ]);
  await editCodexConfig((rest) => [rest, ...tables, ''].join('\n').trimStart());
}

/**
 * Resolves with the servers still in the harness's settings. The token is void
 * in DROIDEX already, so a leftover entry only fails to connect.
 */
async function uninstall(harness) {
  if (harness === 'claude') {
    const left = [];
    for (const { name } of SERVERS) {
      const removed = await claude(['mcp', 'remove', '--scope', 'user', name]).catch(() => null);
      const absent = /No MCP server named/.test(`${removed?.stderr}${removed?.stdout}`);
      if (removed?.code !== 0 && !absent) left.push(name);
    }
    return left;
  }
  try {
    await editCodexConfig((rest) => (rest ? `${rest}\n` : ''));
    return [];
  } catch (error) {
    console.error('The Codex setting was not removed:', error.message);
    return SERVERS.map(({ name }) => name);
  }
}

module.exports = { install, uninstall };

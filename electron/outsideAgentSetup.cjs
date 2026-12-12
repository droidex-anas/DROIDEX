// Puts DROIDEX's secret tools into Claude Code's or Codex's own MCP settings,
// and takes them out again. Claude Code is set up through its own CLI, since
// running sessions rewrite ~/.claude.json; Codex reads its server list from
// config.toml, which is edited here. Either way the token ends up in plain
// text in the user's own config, readable by anything that runs as them.

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveExecutable, runFile } = require('./executable.cjs');
const { SecretsRefusal } = require('./secretsFile.cjs');

const SERVER = 'droidex-secrets';

const CLAUDE_PATHS = [
  path.join(os.homedir(), '.local/bin/claude'),
  path.join(os.homedir(), '.claude/local/claude'),
  '/opt/homebrew/bin/claude',
  '/usr/local/bin/claude',
];

async function claude(args) {
  const executable = await resolveExecutable({ binaryName: 'claude', commonPaths: CLAUDE_PATHS });
  if (!executable) throw new SecretsRefusal('Claude Code is not installed on this Mac.');
  return runFile(executable, args, { cwd: os.homedir() });
}

function codexConfig() {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(home, 'config.toml');
}

// Every line of the droidex-secrets table and its subtables, up to the next table.
// The same header match is in sidecar/src/providers/codex/appServer.ts.
function withoutServer(toml) {
  const ours = new RegExp(String.raw`^\s*\[\s*mcp_servers\s*\.\s*["']?${SERVER}["']?\s*[.\]]`);
  let skipping = false;
  return toml
    .split('\n')
    .filter((line) => {
      if (/^\s*\[/.test(line)) skipping = ours.test(line);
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
  const next = change(withoutServer(current));
  if (next === current) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.droidex-tmp`;
  await fs.rm(temporary, { force: true });
  await fs.writeFile(temporary, next, { mode: 0o600, flag: 'wx' });
  await fs.rename(temporary, file);
}

async function install(harness, { url, token }) {
  if (harness === 'claude') {
    await claude(['mcp', 'remove', '--scope', 'user', SERVER]);
    const added = await claude([
      'mcp',
      'add',
      '--scope',
      'user',
      '--transport',
      'http',
      SERVER,
      url,
      '--header',
      `Authorization: Bearer ${token}`,
    ]);
    if (added.code !== 0) {
      throw new SecretsRefusal(
        'Claude Code did not take the setting. Check that claude runs in your terminal.',
      );
    }
    return;
  }
  await editCodexConfig((rest) =>
    [
      rest,
      '',
      `[mcp_servers.${SERVER}]`,
      `url = ${JSON.stringify(url)}`,
      `http_headers = { Authorization = ${JSON.stringify(`Bearer ${token}`)} }`,
      '',
    ]
      .join('\n')
      .trimStart(),
  );
}

/** Best effort: the token is void in DROIDEX already, so a leftover entry only fails to connect. */
async function uninstall(harness) {
  try {
    if (harness === 'claude') await claude(['mcp', 'remove', '--scope', 'user', SERVER]);
    else await editCodexConfig((rest) => (rest ? `${rest}\n` : ''));
  } catch (error) {
    // Left for the user to remove; nothing it holds still works.
    console.error(`The ${harness} setting was not removed:`, error.message);
  }
}

module.exports = { install, uninstall, withoutServer };

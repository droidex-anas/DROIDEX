import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';

const releaseRepository = 'droidex-anas/DROIDEX';
// Installs up to 1.8.3 read their update feed here.
const mirrorRepository = 'droidex-anas/droidex-releases';
const releaseDirectory = 'release';
// The release workflow asks this before it spends time building, and verifies
// the packages in the job that built them.
const beforeBuild = process.argv.includes('--before-build');
const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
const releaseTag = `v${packageVersion}`;
const checks = [];

function command(file, args, options = {}) {
  return execFileSync(file, args, {
    ...options,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function readJson(file, args, options = {}) {
  return JSON.parse(command(file, args, options));
}

function mirrorOptions() {
  const token = process.env.DROIDEX_RELEASE_GH_TOKEN;
  return token ? { env: { ...process.env, GH_TOKEN: token } } : {};
}

function check(name, run) {
  try {
    checks.push({ name, ok: true, detail: run() });
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    checks.push({ name, ok: false, detail });
  }
}

function requirePublic(repository, options) {
  const { visibility } = readJson(
    'gh',
    ['repo', 'view', repository, '--json', 'visibility'],
    options,
  );
  if (visibility !== 'PUBLIC') throw new Error(`found ${visibility}`);
}

function requireImmutableReleases(repository, options) {
  const { enabled } = readJson(
    'gh',
    ['api', '-H', 'X-GitHub-Api-Version: 2026-03-10', `repos/${repository}/immutable-releases`],
    options,
  );
  if (enabled !== true) throw new Error(`immutable releases are disabled in ${repository}`);
}

check('release repository is public', () => {
  requirePublic(releaseRepository);
  return releaseRepository;
});

// Only an administrator can read this setting, and the workflow's token is not one.
// There, tools/publish-release.sh withdraws a release that is not immutable.
if (process.env.CI !== 'true') {
  check('release repository has immutable releases', () => {
    requireImmutableReleases(releaseRepository);
    return releaseRepository;
  });
}

check('mirror is public and immutable', () => {
  requirePublic(mirrorRepository, mirrorOptions());
  requireImmutableReleases(mirrorRepository, mirrorOptions());
  return mirrorRepository;
});

check('mirror contains only release documentation', () => {
  const entries = readJson('gh', ['api', `repos/${mirrorRepository}/contents`], mirrorOptions());
  const names = entries.map(({ name }) => name).sort();
  if (JSON.stringify(names) !== JSON.stringify(['README.md', 'SECURITY.md'])) {
    throw new Error(`unexpected default-branch files: ${names.join(', ')}`);
  }
  return names.join(', ');
});

check('README discloses how the app is signed', () => {
  const readme = readFileSync('README.md', 'utf8');
  const signingDisclosure = process.env.DROIDEX_SELF_SIGNED_IDENTITY
    ? 'self-signed'
    : 'ad-hoc signed';
  if (!readme.includes(signingDisclosure) || !readme.includes('not notarized')) {
    throw new Error(`README must disclose ${signingDisclosure} signing and missing notarization`);
  }
  return signingDisclosure;
});

check(`${releaseTag} does not already exist`, () => {
  for (const [repository, options] of [
    [releaseRepository, {}],
    [mirrorRepository, mirrorOptions()],
  ]) {
    const releases = readJson(
      'gh',
      ['release', 'list', '--repo', repository, '--limit', '100', '--json', 'tagName'],
      options,
    );
    if (releases.some(({ tagName }) => tagName === releaseTag)) {
      throw new Error(`already released in ${repository}`);
    }
  }
  return 'available';
});

check('release source is clean and preserved on its remote branch', () => {
  const status = command('git', ['status', '--porcelain']);
  if (status) throw new Error('working tree has uncommitted changes');
  const branch = command('git', ['branch', '--show-current']);
  const head = command('git', ['rev-parse', 'HEAD']);
  if (!branch && process.env.CI === 'true') {
    command('git', ['merge-base', '--is-ancestor', head, 'origin/main']);
    return `main@${head}`;
  }
  if (!branch) throw new Error('detached HEAD is allowed only in release CI');
  const remoteHead = command('git', ['rev-parse', `origin/${branch}`]);
  if (head !== remoteHead) throw new Error(`origin/${branch} does not match HEAD`);
  return `${branch}@${head}`;
});

if (!beforeBuild) {
  check('artifacts pass unsigned package verification and checksums', () => {
    command(process.execPath, ['tools/verify-macos-release.mjs', releaseDirectory]);
    command('/usr/bin/shasum', ['--algorithm', '256', '--check', 'SHA256SUMS'], {
      cwd: releaseDirectory,
    });
    return `verified ${releaseTag}`;
  });
}

for (const result of checks) {
  process.stdout.write(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name}: ${result.detail}\n`);
}

const failures = checks.filter(({ ok }) => !ok);
if (failures.length) {
  process.stderr.write(`\nUnsigned release preflight failed: ${failures.length} requirement(s).\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(
    `\nUnsigned ${releaseTag} is ready to ${beforeBuild ? 'build' : 'stage as an immutable draft'}.\n`,
  );
}

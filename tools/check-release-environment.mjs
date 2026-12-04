import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';

const sourceRepository = 'droidex-anas/DROIDEX';
const releaseRepository = 'droidex-anas/droidex-releases';
const releaseEnvironment = 'macos-release';
const releaseBaseBranch = process.env.RELEASE_BASE_BRANCH || 'integration/cross-platform-release-pipeline';
const packageVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
const requiredSecrets = [
  'DATADOG_APPLICATION_ID',
  'DATADOG_CLIENT_TOKEN',
  'DROIDEX_RELEASE_TOKEN',
  'DROIDEX_SIGNING_CERT_P12_BASE64',
  'DROIDEX_SIGNING_CERT_PASSWORD',
  'SENTRY_DSN',
];

const checks = [];

function command(file, args, options = {}) {
  return execFileSync(file, args, {
    ...options,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function readJson(file, args) {
  return JSON.parse(command(file, args));
}

function check(name, run) {
  try {
    const detail = run();
    checks.push({ name, ok: true, detail });
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    checks.push({ name, ok: false, detail });
  }
}

check('source repository is public', () => {
  const repository = readJson('gh', [
    'repo',
    'view',
    sourceRepository,
    '--json',
    'visibility',
  ]);
  if (repository.visibility !== 'PUBLIC') throw new Error(`found ${repository.visibility}`);
  return sourceRepository;
});

check('release repository is public and issue-free', () => {
  const repository = readJson('gh', [
    'repo',
    'view',
    releaseRepository,
    '--json',
    'visibility,hasIssuesEnabled',
  ]);
  if (repository.visibility !== 'PUBLIC') throw new Error(`found ${repository.visibility}`);
  if (repository.hasIssuesEnabled) throw new Error('public issue intake is enabled');
  return releaseRepository;
});

check('release repository contains public docs only', () => {
  const entries = readJson('gh', ['api', `repos/${releaseRepository}/contents`]);
  const names = entries.map(({ name }) => name).sort();
  const expected = ['README.md', 'SECURITY.md'];
  if (JSON.stringify(names) !== JSON.stringify(expected)) {
    throw new Error(`unexpected default-branch files: ${names.join(', ')}`);
  }
  return names.join(', ');
});

check('immutable releases are enabled', () => {
  const setting = readJson('gh', [
    'api',
    '-H',
    'X-GitHub-Api-Version: 2026-03-10',
    `repos/${releaseRepository}/immutable-releases`,
  ]);
  if (setting.enabled !== true) throw new Error('disabled');
  return setting.enforced_by_owner ? 'owner-enforced' : 'repository-enforced';
});

check('macos-release environment has every required secret', () => {
  const configured = readJson('gh', [
    'secret',
    'list',
    '--repo',
    sourceRepository,
    '--env',
    releaseEnvironment,
    '--json',
    'name',
  ]);
  const names = new Set(configured.map(({ name }) => name));
  const missing = requiredSecrets.filter((name) => !names.has(name));
  if (missing.length) throw new Error(`missing: ${missing.join(', ')}`);
  return `${requiredSecrets.length} required secrets configured`;
});

check('macos-release environment only admits version tags', () => {
  const environment = readJson('gh', [
    'api',
    '-H',
    'X-GitHub-Api-Version: 2026-03-10',
    `repos/${sourceRepository}/environments/${releaseEnvironment}`,
  ]);
  if (environment.can_admins_bypass !== false) throw new Error('administrator bypass is enabled');
  if (
    environment.deployment_branch_policy?.protected_branches !== false ||
    environment.deployment_branch_policy?.custom_branch_policies !== true
  ) {
    throw new Error('custom deployment tag policy is disabled');
  }
  const policies = readJson('gh', [
    'api',
    '-H',
    'X-GitHub-Api-Version: 2026-03-10',
    `repos/${sourceRepository}/environments/${releaseEnvironment}/deployment-branch-policies`,
  ]);
  const configuredPolicies = policies.branch_policies ?? [];
  if (
    configuredPolicies.length !== 1 ||
    configuredPolicies[0]?.name !== 'v*' ||
    configuredPolicies[0]?.type !== 'tag'
  ) {
    throw new Error('deployment policy must contain only the v* tag rule');
  }
  return 'v* tags only; administrator bypass disabled';
});

check('release signing certificate pin is configured', () => {
  const pin = command('gh', [
    'variable',
    'get',
    'DROIDEX_SIGNING_CERT_SHA256',
    '--repo',
    sourceRepository,
  ]);
  if (!/^[0-9a-f]{64}$/.test(pin)) throw new Error('pin must be 64 lowercase hex digits');
  return 'DROIDEX_SIGNING_CERT_SHA256 is pinned';
});

check('release workflow passes actionlint', () => {
  command('actionlint', ['.github/workflows/release-desktop.yml']);
  return '.github/workflows/release-desktop.yml';
});

check('release branch is clean', () => {
  const status = command('git', ['status', '--porcelain']);
  if (status) throw new Error('working tree has uncommitted changes');
  return command('git', ['branch', '--show-current']);
});

check('release commit exactly matches the remote release branch', () => {
  const head = command('git', ['rev-parse', 'HEAD']);
  const remote = command('git', ['rev-parse', `origin/${releaseBaseBranch}`]);
  if (head !== remote) {
    throw new Error(`HEAD ${head.slice(0, 12)} != origin/${releaseBaseBranch} ${remote.slice(0, 12)}`);
  }
  return head;
});

check('local release artifacts pass the full verifiers', () => {
  command(process.execPath, ['--import', 'tsx', 'tools/verify-macos-release.mjs', 'release']);
  command(process.execPath, [
    '--import',
    'tsx',
    'tools/verify-desktop-release.mjs',
    'release',
    'win32',
    '--static',
  ]);
  command(process.execPath, [
    '--import',
    'tsx',
    'tools/verify-desktop-release.mjs',
    'release',
    'linux',
    '--static',
  ]);
  command('/usr/bin/shasum', ['--algorithm', '256', '--check', 'SHA256SUMS'], {
    cwd: 'release',
  });
  return `verified DROIDEX ${packageVersion} artifacts (not publication-authorized)`;
});

for (const result of checks) {
  const marker = result.ok ? 'PASS' : 'FAIL';
  process.stdout.write(`${marker}  ${result.name}: ${result.detail}\n`);
}

const failures = checks.filter(({ ok }) => !ok);
if (failures.length) {
  process.stderr.write(`\nRelease preflight failed: ${failures.length} requirement(s) unresolved.\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`\nRelease environment is ready for the signed v${packageVersion} workflow.\n`);
}

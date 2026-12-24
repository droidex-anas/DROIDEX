import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_MANIFESTS = [
  'package.json',
  'sidecar/package.json',
  'packages/icons/package.json',
  'packages/protocol/package.json',
];

// Intentional major-version splits with an explicit removal condition.
// Sidecar stays on zod v3 until @anthropic-ai/claude-agent-sdk and
// zod-to-json-schema support zod v4 without aliases.
const ALLOWED_MAJOR_SPLITS = new Map([['zod', new Set([3, 4])]]);

export function majorOf(range) {
  const match = /(\d+)/.exec(range);
  return match ? Number(match[1]) : null;
}

export function findVersionDrift(manifests, allowedSplits = ALLOWED_MAJOR_SPLITS) {
  const byPackage = new Map();

  for (const { path, manifest } of manifests) {
    const sections = [manifest.dependencies, manifest.devDependencies].filter(Boolean);
    for (const section of sections) {
      for (const [name, range] of Object.entries(section)) {
        if (typeof range !== 'string' || range.startsWith('file:') || range.startsWith('workspace:'))
          continue;
        const major = majorOf(range);
        if (major === null) continue;
        const entries = byPackage.get(name) ?? [];
        entries.push({ path, range, major });
        byPackage.set(name, entries);
      }
    }
  }

  const violations = [];
  for (const [name, entries] of byPackage.entries()) {
    const majors = new Set(entries.map((entry) => entry.major));
    if (majors.size <= 1) continue;
    const allowed = allowedSplits.get(name);
    if (allowed && [...majors].every((major) => allowed.has(major))) continue;
    const detail = entries.map((entry) => `${entry.path}=${entry.range}`).join(', ');
    violations.push(`${name}: conflicting major versions (${detail})`);
  }

  return violations.sort();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.cwd();
  const manifests = DEFAULT_MANIFESTS.map((path) => ({
    path,
    manifest: JSON.parse(readFileSync(join(root, path), 'utf8')),
  }));
  const violations = findVersionDrift(manifests);
  if (violations.length > 0) {
    console.error('Dependency version drift detected:\n' + violations.join('\n'));
    process.exit(1);
  }
  console.log(`Checked ${manifests.length} package manifests for major-version drift.`);
}

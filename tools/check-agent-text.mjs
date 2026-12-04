import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();
const roots = ['AGENTS.md', 'CLAUDE.md', '.claude/skills', '.cursor', 'docs'];
const markdownFiles = [];

function walk(path) {
  if (!existsSync(path)) return;
  if (statSync(path).isFile()) {
    if (path.endsWith('.md')) markdownFiles.push(path);
    return;
  }
  for (const entry of readdirSync(path)) walk(join(path, entry));
}
for (const entry of roots) walk(entry);
const includeAll = process.argv.includes('--all');
const activeFiles = markdownFiles.filter(
  (file) => includeAll || (!file.startsWith('docs/superpowers/') && file !== 'docs/generated/project-reference.md'),
);
markdownFiles.length = 0;
markdownFiles.push(...activeFiles);
markdownFiles.sort();

const rootPackage = JSON.parse(readFileSync('package.json', 'utf8'));
const sidecarPackage = JSON.parse(readFileSync('sidecar/package.json', 'utf8'));
const failures = [];
const inventory = [];

const PATH_REFERENCE = /^(?:\.claude|docs|src|electron|sidecar|packages|tools|remote-web|relay)\/[A-Za-z0-9_./{}<>-]+(?:\.[A-Za-z0-9]+)?$/;
const SKIP_REFERENCE = /[<>{}*]|\$\{|example\.com|^docs\/design-system\/icons\//;

function cleanReference(token) {
  return token.replace(/[),.;:]+$/, '').replace(/^[(]+/, '');
}

for (const file of markdownFiles) {
  const text = readFileSync(file, 'utf8');
  const bytes = Buffer.byteLength(text);
  const lines = text.split('\n');
  inventory.push({ file, bytes, lines: lines.length });

  lines.forEach((line, index) => {
    for (const match of line.matchAll(/`([^`\s]+)`/g)) {
      const reference = cleanReference(match[1]);
      if (!PATH_REFERENCE.test(reference) || SKIP_REFERENCE.test(reference)) continue;
      const withoutAnchor = reference.split('#')[0];
      if (!withoutAnchor) continue;
      const candidates = [
        withoutAnchor,
        `${withoutAnchor}.ts`,
        `${withoutAnchor}.tsx`,
        `${withoutAnchor}.js`,
        `${withoutAnchor}.cjs`,
        `${withoutAnchor}.mjs`,
        join(withoutAnchor, 'index.ts'),
        join(withoutAnchor, 'index.tsx'),
      ];
      if (candidates.some((candidate) => existsSync(join(root, candidate)))) continue;
      failures.push(`${file}:${index + 1}: missing referenced path \`${match[1]}\``);
    }

    if (line.trimStart().startsWith('npm')) {
      for (const match of line.matchAll(/\bnpm run ([a-z][a-z0-9:-]*)/g)) {
        if (!rootPackage.scripts?.[match[1]]) {
          failures.push(`${file}:${index + 1}: missing root script \`${match[1]}\``);
        }
      }
      for (const match of line.matchAll(/\bnpm --prefix sidecar run ([a-z][a-z0-9:-]*)/g)) {
        if (!sidecarPackage.scripts?.[match[1]]) {
          failures.push(`${file}:${index + 1}: missing sidecar script \`${match[1]}\``);
        }
      }
    }
  });
}

if (process.argv.includes('--inventory')) {
  console.log(JSON.stringify(inventory, null, 2));
} else if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Agent-facing documentation references are current (${markdownFiles.length} files).`);
}

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_ROOTS = [
  'AGENTS.md',
  'CLAUDE.md',
  '.agent/skills',
  '.claude/skills',
  '.cursor',
  'docs',
];

const PATH_REFERENCE =
  /^(?:\.agent|\.claude|\.factory|docs|src|electron|sidecar|packages|tools|remote-web|relay)\/[A-Za-z0-9_./{}<>-]+(?:\.[A-Za-z0-9]+)?$/;
const SKIP_REFERENCE = /[<>{}*]|\$\{|example\.com|^docs\/design-system\/icons\//;
const MARKDOWN_LINK = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const MARKDOWN_REF_DEF = /^[ \t]{0,3}\[[^\]]+\]:[ \t]*<?([^>\s]+)>?(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;

function cleanReference(token) {
  return token.replace(/[),.;:]+$/, '').replace(/^[(]+/, '');
}

function isInsideRoot(root, resolvedPath) {
  const rel = relative(resolve(root), resolve(resolvedPath));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

// Derive declared sidecar build/install outputs from sidecar/package.json so
// docs:check validates them accurately on a fresh checkout without a build.
function collectDeclaredSidecarOutputs(sidecarPackage) {
  const outputs = new Set(['sidecar/node_modules']);
  const scripts = Object.values(sidecarPackage.scripts ?? {});
  for (const script of scripts) {
    for (const match of script.matchAll(/--outfile=(dist\/[^\s"']+)/g)) {
      outputs.add('sidecar/dist');
      outputs.add(`sidecar/${match[1]}`);
    }
    const outdir = /--outdir=(dist(?:\/[^\s"']*)?)/.exec(script)?.[1];
    const entryName = /--entry-names=([A-Za-z0-9_-]+)/.exec(script)?.[1];
    const ext = /--out-extension:\.js=(\.[A-Za-z0-9]+)/.exec(script)?.[1] ?? '.js';
    if (outdir) {
      outputs.add(`sidecar/${outdir}`);
      if (entryName) outputs.add(`sidecar/${outdir}/${entryName}${ext}`);
    }
  }
  return outputs;
}

function repoPathExists(root, reference, declaredOutputs) {
  const withoutAnchor = reference.split('#')[0];
  if (!withoutAnchor) return true;
  if (declaredOutputs.has(withoutAnchor)) return true;
  const resolvedBase = normalize(resolve(root, withoutAnchor));
  if (!isInsideRoot(root, resolvedBase)) return false;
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
  return candidates.some((candidate) => {
    const resolved = normalize(resolve(root, candidate));
    return isInsideRoot(root, resolved) && existsSync(resolved);
  });
}

function validateMarkdownTarget(root, absFile, target) {
  if (
    !target ||
    target.startsWith('#') ||
    /^[a-z][a-z0-9+.-]*:/i.test(target) ||
    SKIP_REFERENCE.test(target)
  ) {
    return true;
  }
  const targetPath = target.split('#')[0].split('?')[0];
  if (!targetPath) return true;
  const resolved = targetPath.startsWith('/')
    ? normalize(resolve(root, targetPath.slice(1)))
    : normalize(resolve(dirname(absFile), targetPath));
  return isInsideRoot(root, resolved) && existsSync(resolved);
}

function collectMarkdownFiles(root, roots, includeAll) {
  const files = [];
  const walk = (relOrAbs) => {
    const abs = resolve(root, relOrAbs);
    if (!existsSync(abs)) return;
    if (statSync(abs).isFile()) {
      if (abs.endsWith('.md')) files.push(relative(root, abs));
      return;
    }
    for (const entry of readdirSync(abs)) walk(join(abs, entry));
  };
  for (const entry of roots) walk(entry);
  return files
    .filter(
      (file) =>
        includeAll ||
        (!file.startsWith('docs/superpowers/') && file !== 'docs/generated/project-reference.md'),
    )
    .sort();
}

export function checkAgentText({
  root = process.cwd(),
  roots = DEFAULT_ROOTS,
  includeAll = false,
} = {}) {
  const markdownFiles = collectMarkdownFiles(root, roots, includeAll);
  const rootPackage = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const sidecarPackage = JSON.parse(readFileSync(join(root, 'sidecar/package.json'), 'utf8'));
  const rootScripts = rootPackage.scripts ?? {};
  const sidecarScripts = sidecarPackage.scripts ?? {};
  const declaredOutputs = collectDeclaredSidecarOutputs(sidecarPackage);
  const failures = [];
  const inventory = [];

  for (const file of markdownFiles) {
    const absFile = join(root, file);
    const text = readFileSync(absFile, 'utf8');
    const bytes = Buffer.byteLength(text);
    const lines = text.split('\n');
    inventory.push({ file, bytes, lines: lines.length });

    let inFence = false;
    lines.forEach((line, index) => {
      if (/^[ \t]*```/.test(line)) {
        inFence = !inFence;
      }

      for (const match of line.matchAll(/`([^`\s]+)`/g)) {
        const reference = cleanReference(match[1]);
        const referencePath = reference.split('#')[0];
        if (!PATH_REFERENCE.test(referencePath) || SKIP_REFERENCE.test(reference)) continue;
        if (!repoPathExists(root, reference, declaredOutputs)) {
          failures.push(`${file}:${index + 1}: missing referenced path \`${match[1]}\``);
        }
      }

      if (!inFence) {
        const withoutInlineCode = line.replace(/`[^`]*`/g, '');
        for (const match of withoutInlineCode.matchAll(MARKDOWN_LINK)) {
          const target = match[1];
          if (!validateMarkdownTarget(root, absFile, target)) {
            failures.push(`${file}:${index + 1}: broken markdown link \`${target}\``);
          }
        }
        const refDef = MARKDOWN_REF_DEF.exec(line);
        if (refDef && !validateMarkdownTarget(root, absFile, refDef[1])) {
          failures.push(`${file}:${index + 1}: broken markdown link \`${refDef[1]}\``);
        }
      }

      for (const match of line.matchAll(/\bnpm run ([a-z][a-z0-9:-]*)/g)) {
        if (!Object.hasOwn(rootScripts, match[1])) {
          failures.push(`${file}:${index + 1}: missing root script \`${match[1]}\``);
        }
      }
      for (const match of line.matchAll(/\bnpm --prefix sidecar run ([a-z][a-z0-9:-]*)/g)) {
        if (!Object.hasOwn(sidecarScripts, match[1])) {
          failures.push(`${file}:${index + 1}: missing sidecar script \`${match[1]}\``);
        }
      }
    });
  }

  return { markdownFiles, failures, inventory };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const includeAll = process.argv.includes('--all');
  const { markdownFiles, failures, inventory } = checkAgentText({ includeAll });
  if (process.argv.includes('--inventory')) {
    console.log(JSON.stringify(inventory, null, 2));
  } else if (failures.length > 0) {
    console.error(failures.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`Agent-facing documentation references are current (${markdownFiles.length} files).`);
  }
}

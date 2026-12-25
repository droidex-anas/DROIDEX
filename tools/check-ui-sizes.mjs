// One size system (docs/design-system/rules.md "Sizes"): fails when a change
// adds a size outside it to the interface. The changed `.tsx` files are compared
// with the base, so older screens keep the sizes they have until someone works
// on them, and there is no list of exceptions to maintain.
//
// Usage: node tools/check-ui-sizes.mjs [base-ref]
// Compares the working tree with where the branch left the base: origin/main
// unless one is given, or the last commit in a checkout without it.

import { Linter } from 'eslint';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import tseslint from 'typescript-eslint';
import { EXEMPT_FILES } from './eslint/design-tokens.mjs';

const OFF_SYSTEM = [
  [
    /^text-(?:hero|wordmark|headline|display|title|subheading|body-lg|overline|xs|sm|base|lg|xl|\dxl)$/,
    'text is caption, label, body, prose or heading',
  ],
  [/^rounded(?:-[tblrse]{1,2})?(?:-(?:xs|sm|xl|2xl|3xl))?$/, 'a radius is md, lg or full'],
  [
    /^(?:(?:gap|space)(?:-[xy])?)-(?:0\.5|1\.5|2\.5|3\.5|5|[7-9]|\d\d+)$/,
    'a gap is 1, 2, 3, 4 or 6',
  ],
  [
    /^(?:(?:min-|max-)?h|size)-(?:[5-9]|1[0-2]|control-lg|icon-lg)$|^size-(?:3|3\.5|4)$/,
    'a control is control-sm or control-md, an icon is icon-sm or icon-md',
  ],
];
const SIZE_STYLES = new Set(['fontSize', 'lineHeight', 'borderRadius', 'gap', 'height', 'minHeight']);
const FIXED_SIZE = /^\d*\.?\d+(?:px|rem)?$/;

const sizeRule = {
  create(context) {
    const report = (node, size, why) => {
      context.report({ node, message: `${size}: ${why}` });
    };
    const checkClasses = (node, text) => {
      for (const token of text.split(/\s+/)) {
        const cls = token.slice(token.lastIndexOf(':') + 1).replace(/^[!-]|!$/g, '');
        const rule = OFF_SYSTEM.find(([pattern]) => pattern.test(cls));
        if (rule) report(node, cls, rule[1]);
      }
    };
    return {
      Literal(node) {
        const words = node.parent.type === 'JSXAttribute' && !/class/i.test(node.parent.name.name);
        if (typeof node.value === 'string' && !words) checkClasses(node, node.value);
      },
      TemplateElement(node) {
        checkClasses(node, node.value.cooked ?? '');
      },
      'JSXAttribute[name.name="style"] ObjectExpression > Property'(node) {
        const name = node.key.name ?? node.key.value;
        const { value } = node.value;
        if (!SIZE_STYLES.has(name) || !FIXED_SIZE.test(String(value)) || Number(value) === 0) return;
        report(node, `${name}: ${String(value)}`, 'use a size token');
      },
    };
  },
};

const linter = new Linter({ configType: 'flat' });
const lintConfig = {
  files: ['**/*.tsx'],
  plugins: { ui: { rules: { sizes: sizeRule } } },
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaFeatures: { jsx: true }, ecmaVersion: 'latest', sourceType: 'module' },
  },
  linterOptions: { noInlineConfig: true },
  rules: { 'ui/sizes': 'error' },
};

/** Every off-system size in a file, grouped by what it is. */
function sizesIn(file, source) {
  const found = new Map();
  for (const result of linter.verify(source, lintConfig, { filename: file })) {
    const { ruleId, message, line } = result;
    if (result.fatal) throw new Error(`${file}:${String(line)}: ${message}`);
    // Inline disables do not apply here; ESLint only notes them.
    if (ruleId !== 'ui/sizes') continue;
    found.set(message, [...(found.get(message) ?? []), line]);
  }
  return found;
}

export function runUiSizesCheck(cwd = process.cwd(), baseRef) {
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

  const defaultBase =
    git('for-each-ref', '--format=%(refname)', 'refs/remotes/origin/main').trim() || 'HEAD';
  // A merge being committed already holds what it brings in from the base, so that is not new here.
  const merging = existsSync(resolve(cwd, git('rev-parse', '--git-path', 'MERGE_HEAD').trim()));
  const tips = merging ? ['HEAD', 'MERGE_HEAD'] : ['HEAD'];
  const base = git('merge-base', baseRef ?? defaultBase, ...tips).trim();
  const list = (...args) =>
    git(...args)
      .split('\0')
      .filter((file) => file.endsWith('.tsx') && !/\.(?:test|spec)\.tsx$/.test(file))
      .filter((file) => !EXEMPT_FILES.includes(file));
  const changed = (filter) =>
    list('diff', '--name-only', '-z', '--no-renames', `--diff-filter=${filter}`, base, '--', 'src');
  const before = changed('a');
  const after = [
    ...changed('d'),
    ...list('ls-files', '-z', '--others', '--exclude-standard', '--', 'src'),
  ];

  // Counted over the whole change, so code can move between files with the sizes it has.
  const total = new Map();
  const had = new Map();
  for (const file of before) {
    for (const [size, lines] of sizesIn(file, git('show', `${base}:${file}`))) {
      total.set(size, (total.get(size) ?? 0) - lines.length);
      had.set(`${file} ${size}`, lines.length);
    }
  }
  const grew = [];
  for (const file of after) {
    for (const [size, lines] of sizesIn(file, readFileSync(join(cwd, file), 'utf8'))) {
      total.set(size, (total.get(size) ?? 0) + lines.length);
      if (lines.length > (had.get(`${file} ${size}`) ?? 0)) {
        grew.push({ size, line: `${file}:${lines.join(',')}  ${size}` });
      }
    }
  }
  const added = grew.filter(({ size }) => total.get(size) > 0).map(({ line }) => line);

  if (added.length > 0) {
    return {
      status: 1,
      stdout: '',
      stderr:
        `New sizes outside the system (docs/design-system/rules.md "Sizes"):\n${added.join('\n')}\n` +
        'Use the nearest size there. A size that truly cannot fit is a design decision to raise, not one to add here.\n',
    };
  }
  return {
    status: 0,
    stdout: `No new sizes outside the system in ${String(after.length)} changed files.\n`,
    stderr: '',
  };
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(entry) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  const { status, stdout, stderr } = runUiSizesCheck(process.cwd(), process.argv[2]);
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exit(status);
}

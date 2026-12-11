import assert from 'node:assert/strict';
import test from 'node:test';
import { repoPathInProse } from './prosePaths';

test('repoPathInProse claims file mentions, dropping the line suffix', () => {
  assert.equal(repoPathInProse('docs/architecture.md'), 'docs/architecture.md');
  assert.equal(repoPathInProse('assets/hero.png'), 'assets/hero.png');
  assert.equal(repoPathInProse('docs/spec.pdf'), 'docs/spec.pdf');
  assert.equal(repoPathInProse('data/report.xlsx'), 'data/report.xlsx');
  assert.equal(repoPathInProse('package.json'), 'package.json');
  assert.equal(repoPathInProse('src/components/ChatView.tsx:42'), 'src/components/ChatView.tsx');
  assert.equal(repoPathInProse(' src/lib/diff.ts:12:3 '), 'src/lib/diff.ts');
  assert.equal(repoPathInProse('/Users/me/repo/src/app.ts'), '/Users/me/repo/src/app.ts');
  // Files whose whole name identifies them.
  assert.equal(repoPathInProse('Dockerfile'), 'Dockerfile');
  assert.equal(repoPathInProse('.gitignore'), '.gitignore');
  assert.equal(repoPathInProse('.env'), '.env');
  assert.equal(repoPathInProse('.env.local'), '.env.local');
  assert.equal(repoPathInProse('src/Dockerfile'), 'src/Dockerfile');
  // Windows mentions and a space inside a file name.
  assert.equal(repoPathInProse('src\\components\\App.tsx'), 'src/components/App.tsx');
  assert.equal(repoPathInProse('C:\\Users\\me\\app.ts'), 'C:/Users/me/app.ts');
  assert.equal(repoPathInProse('src/My Component.tsx'), 'src/My Component.tsx');
  assert.equal(repoPathInProse('src/lib/tools.tsx:42'), 'src/lib/tools.tsx');
  assert.equal(repoPathInProse('README.md'), 'README.md');
  assert.equal(repoPathInProse('webpack.config.js'), 'webpack.config.js');
});

test('repoPathInProse leaves ordinary inline code and prose alone', () => {
  assert.equal(repoPathInProse('npm ci'), null);
  assert.equal(repoPathInProse('useState'), null);
  assert.equal(repoPathInProse('either/or'), null);
  assert.equal(repoPathInProse('src/**/*.ts'), null);
  assert.equal(repoPathInProse('https://example.com/a.md'), null);
  assert.equal(repoPathInProse('--no-verify'), null);
  assert.equal(repoPathInProse('src/lib/'), null);
  assert.equal(repoPathInProse('open(path)'), null);
  assert.equal(repoPathInProse('/usr/bin/node'), null);
  assert.equal(repoPathInProse('profile'), null);
  assert.equal(repoPathInProse('git add src/lib/a.ts'), null);
  assert.equal(repoPathInProse('see README.md'), null);
  assert.equal(repoPathInProse('src/a.ts and src/b.ts'), null);
});

test('repoPathInProse needs a file name, not just a dotted or slashed shape', () => {
  const notFiles = [
    // Directories, routes, module names and word lists have no file name.
    'src/components/transcript',
    'api/v1/users',
    'next/font/google',
    '@floating-ui/react/utils',
    'light/dark/system',
    '@droidex/icons',
    'TCP/IP',
    '24/7',
    'w/o',
    // Pages on a site.
    'github.com/org/repo',
    'example.com/docs/index.html',
    'www.example.com',
    // Dotted names that are code, products, versions or words.
    'console.log',
    'process.env',
    'import.meta.env',
    'Node.js',
    'next.js',
    'Menu.Item',
    'v1.7.13',
    'gpt-5.5',
    '10.30',
    'e.g.',
    'a.m.',
    'px-2.5',
    'size-icon-md',
  ];
  for (const text of notFiles) assert.equal(repoPathInProse(text), null, text);
});

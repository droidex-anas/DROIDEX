// Makes the npm package `droidex` from the built worker, so that a PC can start it with
// `npx droidex`. Publishes nothing.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = 'sidecar/dist/npm';
const { version, license } = JSON.parse(readFileSync('package.json', 'utf8'));

const README = `# DROIDEX worker

Lets the computers you run [DROIDEX](https://github.com/droidex-anas/DROIDEX) on use this PC for
tests, builds and other heavy commands. It needs Node 22.13 or newer and Git.

\`\`\`
npx -y droidex
\`\`\`

It shows a code. Type that on your computer, in DROIDEX → Settings → Connections → Add a PC.

\`npx droidex help\` lists the other commands. Your computers can run anything on this PC as you, so
link only computers that are yours.
`;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
copyFileSync('sidecar/dist/worker.mjs', join(OUT, 'worker.mjs'));
copyFileSync('LICENSE', join(OUT, 'LICENSE'));
// The file holds these libraries, whose licenses must come along.
const notices = ['ws', 'zod', '@noble/curves', '@noble/hashes'].map(
  (name) => `${name}\n\n${readFileSync(`sidecar/node_modules/${name}/LICENSE`, 'utf8')}`,
);
writeFileSync(
  join(OUT, 'NOTICE'),
  `DROIDEX\nCopyright 2026 Anas (droidex-anas)\n\nThis package contains:\n\n${notices.join('\n')}`,
);
writeFileSync(join(OUT, 'README.md'), README);
const manifest = {
  name: 'droidex',
  version,
  description: 'Lets your computers use this PC through DROIDEX',
  license,
  repository: 'github:droidex-anas/DROIDEX',
  type: 'module',
  bin: { droidex: 'worker.mjs' },
  files: ['worker.mjs', 'NOTICE'],
  engines: { node: '>=22.13' },
};
writeFileSync(join(OUT, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);

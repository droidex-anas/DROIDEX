import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(repoRoot, 'sidecar', 'src', 'canvas', 'presets', 'droidex');
const parent = join(repoRoot, 'sidecar', 'dist', 'presets');

rmSync(parent, { recursive: true, force: true });
mkdirSync(parent, { recursive: true });
cpSync(source, join(parent, 'droidex'), { recursive: true });

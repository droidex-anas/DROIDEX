import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const files = readdirSync('electron')
  .filter((name) => name.endsWith('.cjs'))
  .sort()
  .map((name) => join('electron', name));

for (const file of files) {
  execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
}

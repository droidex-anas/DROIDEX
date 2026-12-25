// Parses every Electron main-process file as Node's CommonJS loader would.
// `node --check` takes one file at a time, and starting it for each took seconds.
import { globSync, readFileSync } from 'node:fs';
import { compileFunction } from 'node:vm';

const files = globSync('electron/*.cjs');
let failed = files.length === 0;
if (failed) console.error('No Electron files found. Run this from the repository root.');

for (const filename of files) {
  try {
    compileFunction(
      readFileSync(filename, 'utf8'),
      ['exports', 'require', 'module', '__filename', '__dirname'],
      { filename },
    );
  } catch (error) {
    console.error(error.stack);
    failed = true;
  }
}
if (failed) process.exit(1);
console.log(`Checked the syntax of ${files.length} Electron files.`);

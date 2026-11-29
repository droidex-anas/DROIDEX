import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isExecutable, resolveOnPathSync } from '../../Environment.js';

export function resolveOpenCodePath(): string | undefined {
  const candidates = [
    process.env.OPENCODE_PATH,
    resolveOnPathSync('opencode'),
    join(homedir(), '.opencode', 'bin', 'opencode'),
    '/opt/homebrew/bin/opencode',
    '/usr/local/bin/opencode',
  ];
  return candidates.find((path): path is string =>
    Boolean(path && isExecutable(path) && statSync(path, { throwIfNoEntry: false })?.isFile()),
  );
}

export function openCodeMajor(version: string | undefined): number | undefined {
  const major = Number.parseInt(version ?? '', 10);
  return Number.isSafeInteger(major) && major > 0 ? major : undefined;
}

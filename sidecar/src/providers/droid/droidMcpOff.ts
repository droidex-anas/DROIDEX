import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { droidexUserDataDir } from '../../droidexPaths.js';
import { mcpSwitches } from '../../mcpSwitches.js';

/**
 * A settings file for one Droid session that turns off the servers switched off
 * for Droid, or undefined when none are. Droid reads it above the user's own
 * settings and writes to neither. The file is named by its content, so a running
 * session's never changes under it.
 */
export function droidMcpOffSettings(): string | undefined {
  const names = mcpSwitches.offFor('droid').map(({ name }) => name);
  if (names.length === 0) return undefined;
  // Droid takes only a complete entry, so each names a command that never runs.
  const off = { type: 'stdio', command: 'true', args: [], disabled: true };
  const settings = JSON.stringify({
    mcp: { mcpServers: Object.fromEntries(names.sort().map((name) => [name, off])) },
  });
  const folder = join(droidexUserDataDir(), 'droid-mcp-off');
  const hash = createHash('sha256').update(settings).digest('hex').slice(0, 16);
  const file = join(folder, `${hash}.json`);
  if (!existsSync(file)) {
    mkdirSync(folder, { recursive: true });
    const temporary = `${file}.${String(process.pid)}.tmp`;
    writeFileSync(temporary, settings, { mode: 0o600 });
    renameSync(temporary, file);
  }
  return file;
}

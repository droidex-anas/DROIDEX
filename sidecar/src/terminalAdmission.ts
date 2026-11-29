import path from 'node:path';

// Only Electron's private child-process channel can acquire these leases.
// They never expire while Electron can still spawn; disconnect is crash recovery.
export function registerTerminalAdmission(
  acquire: (cwd: string) => (() => void) | undefined,
  channel: Pick<NodeJS.Process, 'send' | 'connected'> & {
    on(event: 'message' | 'disconnect', listener: (message: unknown) => void): unknown;
  },
): void {
  const leases = new Map<string, () => void>();
  channel.on('message', (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const { type, id, cwd } = message as Record<string, unknown>;
    if (typeof id !== 'string' || !id) return;
    if (type === 'terminal.release') {
      leases.get(id)?.();
      leases.delete(id);
      return;
    }
    if (type !== 'terminal.acquire') return;
    if (!channel.connected || leases.has(id)) return;
    const release = typeof cwd === 'string' && path.isAbsolute(cwd) ? acquire(cwd) : undefined;
    if (release) leases.set(id, release);
    channel.send?.({ type: 'terminal.admitted', id, ok: release !== undefined }, (error) => {
      if (!error) return;
      console.error('Terminal admission reply failed:', error.message);
    });
  });
  channel.on('disconnect', () => {
    for (const release of leases.values()) release();
    leases.clear();
  });
}

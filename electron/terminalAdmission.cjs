const { randomUUID } = require('node:crypto');

// Bound to one sidecar run. A timeout abandons the request, never expires a
// granted lease: release follows acquire on the same ordered IPC channel.
function createTerminalAdmissionChannel(child, isCurrent) {
  const pending = new Map();
  let closed = false;
  function send(message) {
    if (!child.connected) return;
    try {
      child.send(message, (error) => {
        if (error) close(error);
      });
    } catch (error) {
      close(error);
    }
  }
  function close(error = new Error('Terminal admission channel closed.')) {
    closed = true;
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  }
  child.on('disconnect', close);
  child.on('exit', () => close());
  child.on('message', (message) => {
    if (message?.type !== 'terminal.admitted' || typeof message.id !== 'string') return;
    pending.get(message.id)?.resolve(message.ok === true);
  });
  return async (cwd) => {
    if (closed || !isCurrent() || !child.connected)
      throw new Error('Terminal admission is unavailable.');
    const id = randomUUID();
    const release = () => send({ type: 'terminal.release', id });
    let timer;
    try {
      const admitted = await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timer = setTimeout(() => reject(new Error('Terminal admission timed out.')), 5_000);
        timer.unref?.();
        send({ type: 'terminal.acquire', id, cwd });
      });
      if (!admitted)
        throw new Error(
          'This temporary worktree is being removed. Try again from the main checkout.',
        );
      return {
        requireCurrent() {
          if (closed || !isCurrent() || !child.connected)
            throw new Error('The sidecar stopped before terminal creation.');
        },
        release,
      };
    } catch (error) {
      release();
      throw error;
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  };
}

module.exports = { createTerminalAdmissionChannel };

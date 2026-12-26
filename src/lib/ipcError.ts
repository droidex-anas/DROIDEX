/**
 * What went wrong, as the desktop host worded it. A rejected IPC call arrives
 * wrapped as "Error invoking remote method '…': Error: …"; nobody should read
 * the wrapper.
 */
export function ipcErrorMessage(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

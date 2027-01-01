/** Where the relay finds the PC with this fingerprint. Only its key can claim the address. */
export function pcAddress(id: string): string {
  return `pc-${Buffer.from(id, 'base64url').toString('hex').slice(0, 26)}`;
}

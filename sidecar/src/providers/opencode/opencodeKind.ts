export const OPENCODE_KIND = 'opencode';

export function isOpenCodeProvider(value: unknown): boolean {
  return value === OPENCODE_KIND;
}

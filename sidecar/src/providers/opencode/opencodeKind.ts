import type { ProviderKind } from '@droidex/protocol';

// The protocol linkage slice adds this literal; keeping it here lets the provider compile independently.
export const OPENCODE_KIND = 'opencode' as ProviderKind;

export function isOpenCodeProvider(value: unknown): boolean {
  return value === 'opencode';
}

import type { Autonomy } from '@droidex/protocol';

/** Autonomy a new session from this draft starts with. */
export function draftSessionAutonomy({
  design,
  override,
  appDefault,
}: {
  design: boolean;
  override: Autonomy | null;
  appDefault: Autonomy;
}): Autonomy {
  // Design iteration should not stop for permission.
  if (design) return 'high';
  return override ?? appDefault;
}

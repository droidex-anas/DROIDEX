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
  // Design iteration should not stop for permission; keep bypass if already chosen.
  if (design) return (override ?? appDefault) === 'bypass' ? 'bypass' : 'high';
  return override ?? appDefault;
}

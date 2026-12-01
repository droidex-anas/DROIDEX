import type { Autonomy } from '@droidex/protocol';

/** Autonomy a new session from this draft starts with. */
export function draftSessionAutonomy({
  design,
  project,
  override,
  appDefault,
}: {
  design: boolean;
  project: boolean;
  override: Autonomy | null;
  appDefault: Autonomy;
}): Autonomy {
  // Design iteration should not stop for permission, and a lead cannot raise
  // a thread past its own autonomy.
  if (design || (project && override === null)) return 'high';
  return override ?? appDefault;
}

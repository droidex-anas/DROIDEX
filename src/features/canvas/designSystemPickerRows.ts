// The design-system picker's list (spec §9): which kits a search shows and in
// what order. Auto leads, then the kits chosen recently, the presets in the
// sidecar's order and the user's kits, the most recently saved first.

import { AUTO_DESIGN_SYSTEM, type DesignSystemChoice } from './designSystemChoices';
import { sameKit } from './designSystemsState';
import { requestDesignSystem, type FramePin } from './framePins';
import type { PreviewMode } from './PreviewModeToggle';
import type { DesignSystemSummary } from '@droidex/protocol';

/** A kit listed in one section; a recent kit is listed again in its own, so the key names both. */
export interface PickerRow {
  key: string;
  kit: DesignSystemSummary;
}

export interface PickerSections {
  auto: PickerRow[];
  recent: PickerRow[];
  presets: PickerRow[];
  yours: PickerRow[];
}

/** `recentIds` newest first; Recent is left out of a search. */
export function pickerRows(
  systems: readonly DesignSystemSummary[],
  query: string,
  recentIds: readonly string[],
): PickerSections {
  const needle = query.trim().toLocaleLowerCase();
  const shown = needle
    ? systems.filter((kit) => kit.name.toLocaleLowerCase().includes(needle))
    : systems;
  const rows = (section: string, kits: DesignSystemSummary[]) =>
    kits.map((kit) => ({ key: `${section}-${kit.id}`, kit }));
  const recent = needle
    ? []
    : recentIds.flatMap((id) => systems.filter((kit) => kit.id === id && kit.kind !== 'auto'));
  return {
    auto: rows(
      'auto',
      shown.filter((kit) => kit.kind === 'auto'),
    ),
    recent: rows('recent', recent),
    presets: rows(
      'preset',
      shown.filter((kit) => kit.kind === 'preset'),
    ),
    yours: rows('user', shown.filter((kit) => kit.kind === 'user').sort(newestSavedFirst)),
  };
}

/** A kit with no saved time sorts after the dated ones, then by name. */
function newestSavedFirst(left: DesignSystemSummary, right: DesignSystemSummary): number {
  if (left.savedAt !== right.savedAt) {
    if (left.savedAt === null) return 1;
    if (right.savedAt === null) return -1;
    return right.savedAt.localeCompare(left.savedAt);
  }
  return left.name.localeCompare(right.name);
}

/** The kit the chip names: the one the next request runs under, by the send's own rule. */
export function shownKit(
  pins: readonly FramePin[],
  choice: DesignSystemChoice | null,
  systems: readonly DesignSystemSummary[] | null,
): DesignSystemChoice {
  const ref = requestDesignSystem(pins, choice?.ref ?? null);
  if (choice) return { ref, name: choice.name };
  if (sameKit(ref, AUTO_DESIGN_SYSTEM.ref)) return { ref, name: AUTO_DESIGN_SYSTEM.name };
  const listed = systems?.find((kit) => sameKit(kit, ref));
  return { ref, name: listed?.name ?? 'Pinned frame’s kit' };
}

/** What picking a kit pins: this version, in the mode the picker previews. */
export function choiceOf(kit: DesignSystemSummary, mode: PreviewMode): DesignSystemChoice {
  return { ref: { id: kit.id, version: kit.version, mode }, name: kit.name };
}

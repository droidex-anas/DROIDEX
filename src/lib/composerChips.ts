// What Backspace deletes from the attachment row once the draft is empty.
//
// Backspace works outward from the caret, the way it does in text. Skills and
// plugins sit on the caret's own line, so they go first (the composer takes
// those off itself); pasted texts sit right above it and go next, then the
// attachment row above them, unwound from its right edge. Each press removes
// one whole thing.

export interface ComposerChips {
  pastedTextIds: readonly string[];
  pastedImageIds: readonly string[];
  pastedFileIds: readonly string[];
  imagePaths: readonly string[];
  documentPaths: readonly string[];
}

export type ChipRemoval =
  | { chip: 'pastedText'; id: string }
  | { chip: 'attachment'; path: string }
  | { chip: 'pastedImage'; id: string }
  | { chip: 'pastedFile'; id: string }
  | null;

export function chipRemovedByBackspace(chips: ComposerChips): ChipRemoval {
  const pastedText = chips.pastedTextIds.at(-1);
  if (pastedText !== undefined) return { chip: 'pastedText', id: pastedText };
  const document = chips.documentPaths.at(-1);
  if (document !== undefined) return { chip: 'attachment', path: document };
  const image = chips.imagePaths.at(-1);
  if (image !== undefined) return { chip: 'attachment', path: image };
  const pastedFile = chips.pastedFileIds.at(-1);
  if (pastedFile !== undefined) return { chip: 'pastedFile', id: pastedFile };
  const pasted = chips.pastedImageIds.at(-1);
  if (pasted !== undefined) return { chip: 'pastedImage', id: pasted };
  return null;
}

import type { RemoteProfile } from '../../../packages/remote/src/desktop';

export interface PickedPhoto {
  image: HTMLImageElement;
  /** The object URL the image was read from, revoked by whoever holds the photo. */
  url: string;
}

/** Decodes a chosen file. The browser applies its EXIF orientation. */
export async function openPhoto(file: File): Promise<PickedPhoto> {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  const fail = (): never => {
    URL.revokeObjectURL(url);
    throw new Error('This picture could not be opened. Choose a JPEG, PNG or WebP image.');
  };
  try {
    await image.decode();
  } catch {
    fail();
  }
  // A dimensionless SVG decodes yet has no pixels to crop.
  if (!image.naturalWidth || !image.naturalHeight) fail();
  return { image, url };
}

/** The edited profile as saved. A removed photo is left out, which clears it on the laptop. */
export function profileToSave(draft: RemoteProfile): RemoteProfile {
  const profile = {
    displayName: draft.displayName.trim(),
    username: draft.username.trim().toLowerCase(),
  };
  return draft.photo ? { ...profile, photo: draft.photo } : profile;
}

// Kept apart from profile.ts, which pulls in the Remote crypto, so the
// renderer's first screen can check a remembered photo without loading it.

// A 256px square picture is a tenth of this; the cap bounds what a browser may store.
export const MAX_PROFILE_PHOTO_CHARS = 96 * 1024;
const PROFILE_PHOTO_PATTERN = /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/;

/** A profile picture is an inline raster image: never a link, and never SVG, which can carry script. */
export function isProfilePhoto(value: string): boolean {
  return value.length <= MAX_PROFILE_PHOTO_CHARS && PROFILE_PHOTO_PATTERN.test(value);
}

import type { BotLook } from '@droidex/protocol';

/**
 * Twelve looks picked by hand for the Character dialog: every shape and every
 * hue, never the same pair twice, some dressed up and some bare.
 */
export const CURATED_LOOKS: BotLook[] = [
  // The Chief of Staff's own face comes first, so it is always one tap away.
  { shape: 'orb', hue: 'orange', eyes: 'round', head: 'bunny-ears', face: 'blush', tilt: -4 },
  { shape: 'bloom', hue: 'teal', eyes: 'round', head: null, face: null, tilt: 4 },
  { shape: 'clover', hue: 'blue', eyes: 'dot', head: 'antenna', face: null, tilt: -4 },
  { shape: 'peak', hue: 'violet', eyes: 'sleepy', head: 'beanie', face: null, tilt: 0 },
  { shape: 'cloud', hue: 'rose', eyes: 'wide', head: null, face: 'blush', tilt: 4 },
  { shape: 'pebble', hue: 'amber', eyes: 'bean', head: 'sprout', face: null, tilt: 0 },
  { shape: 'orb', hue: 'blue', eyes: 'round', head: 'headphones', face: null, tilt: -4 },
  { shape: 'bloom', hue: 'violet', eyes: 'dot', head: 'cat-ears', face: null, tilt: 0 },
  { shape: 'clover', hue: 'amber', eyes: 'wide', head: null, face: 'round-glasses', tilt: 4 },
  { shape: 'peak', hue: 'teal', eyes: 'bean', head: 'cap', face: null, tilt: 0 },
  { shape: 'cloud', hue: 'orange', eyes: 'dot', head: null, face: 'square-glasses', tilt: -4 },
  { shape: 'pebble', hue: 'rose', eyes: 'sleepy', head: 'cat-ears', face: 'blush', tilt: 0 },
];

export function sameLook(a: BotLook, b: BotLook): boolean {
  return (
    a.shape === b.shape &&
    a.hue === b.hue &&
    a.eyes === b.eyes &&
    a.head === b.head &&
    a.face === b.face &&
    a.tilt === b.tilt
  );
}

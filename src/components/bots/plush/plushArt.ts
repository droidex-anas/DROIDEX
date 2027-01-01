import type { BotHue, BotLook } from '@droidex/protocol';
import plush from './plush.json';

// A bot's body and what it wears on its head are pictures, baked by
// scripts/bot-plush/bake.mjs: a big set with every fibre, and a small one that
// stays clean in a sidebar. Its face is drawn live over them (../BotEyes).

const SMALL_UP_TO = 48;

// The small ones are data, there in the first frame. From a file a body can come
// in after its eyes, however often it was shown before.
const FILES = {
  ...import.meta.glob<string>('./small/*.webp', {
    query: '?inline',
    import: 'default',
    eager: true,
  }),
  ...import.meta.glob<string>('./large/*.webp', {
    query: '?url&no-inline',
    import: 'default',
    eager: true,
  }),
};

/** One baked picture, placed on the avatar's 48-unit grid. */
export interface Picture {
  src: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PlushArt {
  /** The same for every look that wears the same pictures. */
  id: string;
  /** Its pictures have to load first. */
  loads: boolean;
  hue: BotHue;
  /** Ears grow from behind the head. */
  behind: Picture[];
  body: Picture;
  worn: Picture[];
  /** Where a hat hides the head: its left and right sides and its brim. */
  hat: { left: number; right: number; brim: number } | null;
  /** A stalk sways on its own; everything else moves with the head. */
  sways: boolean;
  /** The top of its head. */
  top: number;
}

const BOX: Record<'large' | 'small', Record<string, Omit<Picture, 'src'>>> = plush.box;

/** The pictures a look wears, and where, for an avatar this many pixels wide. */
export function plushArt({ shape, hue, head }: BotLook, size: number): PlushArt {
  const detail = size > SMALL_UP_TO ? 'large' : 'small';
  const seat = plush.seat[shape];
  const picture = (file: string, geometry: string, [dx, dy]: number[] = [0, 0]): Picture => {
    const box = BOX[detail][geometry];
    return { ...box, src: FILES[`./${detail}/${file}.webp`], x: box.x + dx, y: box.y + dy };
  };
  const bare: PlushArt = {
    id: [shape, hue, head, detail].join(' '),
    loads: detail === 'large',
    hue,
    behind: [],
    body: picture(`${shape}-${hue}`, shape),
    worn: [],
    hat: null,
    sways: head === 'antenna' || head === 'sprout',
    top: seat.top,
  };
  switch (head) {
    case null:
      return bare;
    case 'bunny-ears':
      return { ...bare, behind: [picture(`bunny-ears-${hue}`, 'bunny-ears', seat.crown)] };
    case 'cat-ears':
      return { ...bare, behind: [picture(`cat-ears-${hue}`, 'cat-ears', seat['cat-ears'])] };
    case 'antenna':
      return { ...bare, worn: [picture(`antenna-${hue}`, 'antenna', seat.crown)] };
    case 'sprout':
      return { ...bare, worn: [picture('sprout', 'sprout', seat.crown)] };
    case 'beanie':
    case 'cap':
    case 'santa-hat': {
      const [left, right, brim] = plush.inside[head];
      const [dx, dy] = seat[head];
      return {
        ...bare,
        // Red on every bot.
        worn: [picture(head === 'santa-hat' ? head : `${head}-${hue}`, head, seat[head])],
        hat: { left: left + dx, right: right + dx, brim: brim + dy },
      };
    }
    case 'headphones':
      return {
        ...bare,
        worn: [
          picture(`band-${shape}`, `band-${shape}`),
          picture(`left-cup-${hue}`, 'left-cup', seat['left-cup']),
          picture(`right-cup-${hue}`, 'right-cup', seat['right-cup']),
        ],
      };
  }
}

import type { BotLook } from '@droidex/protocol';
import { TeammateFace } from './TeammateFace';

/** Larger than the icons around it, over a slot of their size, as the Bot's face in the sidebar. */
const FACE_PX = 22;
const LOOK: BotLook = {
  shape: 'pebble',
  hue: 'violet',
  eyes: 'dot',
  head: null,
  face: 'round-glasses',
  tilt: 4,
};

/** Stands for all teammates where other places have a line icon. */
export function TeammatesIcon() {
  return (
    <span className="flex size-icon-md shrink-0 items-center justify-center">
      <TeammateFace look={LOOK} size={FACE_PX} />
    </span>
  );
}

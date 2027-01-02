import type { BotLook, BotMood } from '@droidex/protocol';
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

/** A face in place of a line icon. */
export function FaceAsIcon({ look, mood }: { look: BotLook; mood?: BotMood }) {
  return (
    <span className="flex size-icon-md shrink-0 items-center justify-center">
      <TeammateFace look={look} mood={mood} size={FACE_PX} />
    </span>
  );
}

/** Stands for all teammates where other places have a line icon. */
export function TeammatesIcon() {
  return <FaceAsIcon look={LOOK} />;
}

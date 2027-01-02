import { useTeammates } from './client';
import { TeammateFace } from './TeammateFace';

/** The face of the teammate a tag names, on the team or offered in the menu. One that is gone or renamed since leaves its place empty. */
export default function TaggedFace({ name, size }: { name: string; size: number }) {
  const teammates = useTeammates((all) => all.teammates);
  const presets = useTeammates((all) => all.presets);
  const look = [...teammates, ...presets].find((teammate) => teammate.name === name)?.look;
  return look && <TeammateFace look={look} size={size} />;
}

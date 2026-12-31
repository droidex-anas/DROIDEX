import type { ReactNode } from 'react';

/** Its face has its place before it is there. */
export function MentionShape({ name, face }: { name: ReactNode; face?: ReactNode }) {
  return (
    <span className="skill-mention teammate-mention">
      <span>{face}</span>
      {name}
    </span>
  );
}

import type { Teammate } from '@droidex/protocol';
import { TagCard } from '../../components/bots/chat/TagCard';
import { MentionShape } from '../../components/transcript/MentionShape';
import { Tooltip } from '../../components/ui/Tooltip';
import { useStoreDispatch } from '../../hooks/useStore';
import { useTeammates } from './client';
import { TeammateFace } from './TeammateFace';

/** The teammate a sent message names. One that is gone or renamed since is a word, as it was typed. */
export default function MentionTag({ name }: { name: string }) {
  const loaded = useTeammates((all) => all.loaded);
  const teammate = useTeammates((all) => all.teammates).find((one) => one.name === name);
  if (teammate) return <TeammateTag teammate={teammate} />;
  return loaded ? `@${name}` : <MentionShape name={name} />;
}

/** A teammate in running text: rest on it to see what it does, press it to open it. */
export function TeammateTag({
  teammate: { id, name, about, look },
  onOpen,
}: {
  teammate: Teammate;
  /** With the teammate's page, for a chat that lies over it. */
  onOpen?: () => void;
}) {
  const dispatch = useStoreDispatch();
  return (
    <Tooltip
      variant="card"
      placement="bottom-start"
      label={<TagCard mark={<TeammateFace look={look} size={24} />} title={name} detail={about} />}
    >
      <a
        href={`droidex:teammate/${id}`}
        onClick={(event) => {
          event.preventDefault();
          dispatch({ type: 'OPEN_TEAMMATES', teammateId: id });
          onOpen?.();
        }}
      >
        <MentionShape name={name} face={<TeammateFace look={look} size={20} />} />
      </a>
    </Tooltip>
  );
}

import type { ReactNode } from 'react';
import { Chat, Project, Task, type IconComponent } from '@droidex/icons';
import type { BotLook } from '@droidex/protocol';
import { useBot } from '../../../features/bot/bot';
import { ARTIFACT_KIND_META, listedKind } from '../../../features/library/libraryFormat';
import { useLibrary } from '../../../features/library/useLibrary';
import { comeFromBot, useTeammates } from '../../../features/teammates/client';
import { TeammateTag as Mention } from '../../../features/teammates/MentionTag';
import { TeammateFace } from '../../../features/teammates/TeammateFace';
import type { AppLink } from '../../../lib/appLinks';
import { formatRelativeTime } from '../../../lib/time';
import { toast } from '../../../lib/toast';
import { Tooltip } from '../../ui/Tooltip';
import { closeBotChat } from '../botChatOpen';
import { StatusIcon } from '../kit/status';
import { whyNot } from './act';
import { showPage } from './botUi';
import { standingOf } from './jobs';
import { openFromLibrary } from './openFromLibrary';
import { TagCard } from './TagCard';
import { useUserChat } from './userChat';

interface TagProps {
  id: string;
  /** What the bot called it. */
  children: ReactNode;
}

/** Something the bot named in a message: rest on it to see how it stands, press it to open it. */
export function BotTag({ link, children }: { link: AppLink; children: ReactNode }) {
  const Tag = TAG[link.kind];
  return <Tag id={link.id}>{children}</Tag>;
}

const TAG = {
  job: JobTag,
  file: FileTag,
  chat: ChatTag,
  project: ChatTag,
  teammate: TeammateTag,
};

function JobTag({ id, children }: TagProps) {
  const job = useBot(({ snapshot }) =>
    snapshot?.activity.find(({ commitmentId }) => commitmentId === id),
  );
  if (!job) return children;
  return (
    <Tag
      href={`droidex:job/${id}`}
      icon={Task}
      mark={<StatusIcon status={standingOf(job)} labelled />}
      title={job.title}
      detail={job.preview}
      onOpen={() => {
        showPage({ kind: 'job', id });
      }}
    >
      {children}
    </Tag>
  );
}

function FileTag({ id, children }: TagProps) {
  const { snapshot } = useLibrary();
  const artifact = snapshot?.artifacts.find((one) => one.id === id);
  if (!artifact) return children;
  const { icon: Icon, label } = ARTIFACT_KIND_META[listedKind(artifact)];
  return (
    <Tag
      href={`droidex:file/${id}`}
      icon={Icon}
      mark={<Icon className="size-icon-md" />}
      title={artifact.title}
      detail={`${label} · ${formatRelativeTime(artifact.updatedAt)}`}
      onOpen={() => {
        openFromLibrary(id).catch((error: unknown) => {
          toast.error(whyNot(error));
        });
      }}
    >
      {children}
    </Tag>
  );
}

/** One of the user's own chats or Projects. */
function ChatTag({ id, children }: TagProps) {
  const chat = useUserChat(id);
  if (!chat) return children;
  const { kind, title, mark, about, look, standing, open } = chat;
  return (
    <Tag
      href={`droidex:${kind}/${id}`}
      icon={kind === 'chat' ? Chat : Project}
      look={look}
      mark={mark}
      title={title}
      detail={`${about} · ${standing}`}
      onOpen={open}
    >
      {children}
    </Tag>
  );
}

function TeammateTag({ id, children }: TagProps) {
  const teammate = useTeammates((all) => all.teammates).find((one) => one.id === id);
  if (!teammate) return children;
  return (
    <Mention
      teammate={teammate}
      onOpen={() => {
        comeFromBot();
        closeBotChat();
      }}
    />
  );
}

function Tag({
  href,
  icon: Icon,
  look,
  mark,
  title,
  detail,
  onOpen,
  children,
}: {
  href: string;
  icon?: IconComponent;
  /** A teammate's face instead of the icon. */
  look?: BotLook;
  /** How it stands or what it is, in the card. */
  mark: ReactNode;
  title: string;
  detail: string;
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip
      variant="card"
      placement="bottom-start"
      label={<TagCard mark={mark} title={title} detail={detail} />}
    >
      <a
        href={href}
        onClick={(event) => {
          event.preventDefault();
          onOpen();
        }}
        className="group/tag text-link"
      >
        {look ? (
          <span aria-hidden="true" className="-my-1 mr-1 inline-flex align-middle">
            <TeammateFace look={look} size={20} />
          </span>
        ) : (
          Icon && <Icon aria-hidden="true" className="mr-1 inline-block size-icon-sm" />
        )}
        <span className="underline decoration-link/40 underline-offset-2 transition-colors duration-quick ease-out group-hover/tag:decoration-link">
          {children}
        </span>
      </a>
    </Tooltip>
  );
}

import type { ReactNode } from 'react';
import { Chat, Project, Task, type IconComponent } from '@droidex/icons';
import type { BotLook } from '@droidex/protocol';
import { useBot } from '../../../features/bot/bot';
import { ARTIFACT_KIND_META, listedKind } from '../../../features/library/libraryFormat';
import { useLibrary } from '../../../features/library/useLibrary';
import { useTeammates } from '../../../features/teammates/client';
import { TeammateFace } from '../../../features/teammates/TeammateFace';
import { useStoreDispatch } from '../../../hooks/useStore';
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
  const dispatch = useStoreDispatch();
  const teammate = useTeammates((all) => all.teammates).find((one) => one.id === id);
  if (!teammate) return children;
  const { name, about, look } = teammate;
  return (
    <Tag
      href={`droidex:teammate/${id}`}
      look={look}
      mark={<TeammateFace look={look} size={24} />}
      title={name}
      detail={about}
      onOpen={() => {
        dispatch({ type: 'OPEN_TEAMMATES', teammateId: id });
        closeBotChat();
      }}
    >
      {children}
    </Tag>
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
      label={
        <span className="flex w-80 items-center gap-3 p-3">
          <span className="flex size-control-md shrink-0 items-center justify-center rounded-lg bg-bg text-primary">
            {mark}
          </span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-body-strong text-primary">{title}</span>
            <span className="block truncate text-body text-muted">{detail}</span>
          </span>
        </span>
      }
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

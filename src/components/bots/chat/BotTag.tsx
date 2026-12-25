import type { ReactNode } from 'react';
import { Chat, Project, Task, type IconComponent } from '@droidex/icons';
import type { BotActivityRow } from '@droidex/protocol';
import { useBot } from '../../../features/bot/bot';
import { ARTIFACT_KIND_META, listedKind } from '../../../features/library/libraryFormat';
import { useLibrary } from '../../../features/library/useLibrary';
import type { AppLink } from '../../../lib/appLinks';
import { formatRelativeTime } from '../../../lib/time';
import { toast } from '../../../lib/toast';
import { Tooltip } from '../../ui/Tooltip';
import { StatusIcon } from '../kit/status';
import { whyNot } from './act';
import { showPage } from './botUi';
import { standingOf, useJobDetail } from './jobs';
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

const TAG = { job: JobTag, file: FileTag, chat: ChatTag, project: ChatTag };

function JobTag({ id, children }: TagProps) {
  const job = useBot(({ snapshot }) =>
    snapshot?.activity.find(({ commitmentId }) => commitmentId === id),
  );
  if (!job) return children;
  return (
    <Tag
      href={`droidex:job/${id}`}
      icon={Task}
      mark={<JobMark job={job} />}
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

/** Only an open card asks for the job's details. */
function JobMark({ job }: { job: BotActivityRow }) {
  const detail = useJobDetail(job.commitmentId, job.status === 'running');
  const snapshot = useBot((state) => state.snapshot);
  return snapshot && <StatusIcon status={standingOf(job, detail, snapshot)} labelled />;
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
  const { kind, title, mark, about, standing, open } = chat;
  return (
    <Tag
      href={`droidex:${kind}/${id}`}
      icon={kind === 'chat' ? Chat : Project}
      mark={mark}
      title={title}
      detail={`${about} · ${standing}`}
      onOpen={open}
    >
      {children}
    </Tag>
  );
}

function Tag({
  href,
  icon: Icon,
  mark,
  title,
  detail,
  onOpen,
  children,
}: {
  href: string;
  icon: IconComponent;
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
        <Icon aria-hidden="true" className="mr-1 inline-block size-icon-sm" />
        <span className="underline decoration-link/40 underline-offset-2 transition-colors duration-quick ease-out group-hover/tag:decoration-link">
          {children}
        </span>
      </a>
    </Tooltip>
  );
}

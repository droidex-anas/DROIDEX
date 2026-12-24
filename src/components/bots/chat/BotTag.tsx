import type { ReactNode } from 'react';
import { Chat, Project, Task, type IconComponent } from '@droidex/icons';
import { useBot } from '../../../features/bot/bot';
import { ARTIFACT_KIND_META, listedKind } from '../../../features/library/libraryFormat';
import { useLibrary } from '../../../features/library/useLibrary';
import { useProject } from '../../../features/projects/client';
import { projectIsBusy, projectSessionIds } from '../../../features/projects/projectActivity';
import { PROVIDER_LABELS } from '../../../features/providers/providerIdentity';
import { useStoreDispatch, useStoreSelector } from '../../../hooks/useStore';
import type { AppLink } from '../../../lib/appLinks';
import { chatDisplayTitle } from '../../../lib/chatMetadata';
import { sessionIsLive } from '../../../lib/sessions';
import { formatRelativeTime } from '../../../lib/time';
import { toast } from '../../../lib/toast';
import { Tooltip } from '../../ui/Tooltip';
import { closeBotChat } from '../botChatOpen';
import { HarnessMark } from '../kit/BotCard';
import { COMMITMENT_STATUS, STATUS, StatusIcon } from '../kit/status';
import { whyNot } from './act';
import { showPage } from './botUi';
import { openFromLibrary } from './openFromLibrary';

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

const TAG = { job: JobTag, file: FileTag, chat: ChatTag, project: ProjectTag };

function JobTag({ id, children }: TagProps) {
  const job = useBot(({ snapshot }) =>
    snapshot?.activity.find(({ commitmentId }) => commitmentId === id),
  );
  if (!job) return children;
  const status = COMMITMENT_STATUS[job.status];
  return (
    <Tag
      href={`droidex:job/${id}`}
      icon={Task}
      mark={<StatusIcon status={status} labelled />}
      title={job.title}
      detail={`${STATUS[status].label} · ${job.preview}`}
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

function ChatTag({ id, children }: TagProps) {
  const dispatch = useStoreDispatch();
  const session = useStoreSelector(({ sessions }) => (id in sessions ? sessions[id] : undefined));
  const meta = useStoreSelector(({ chatMetadata }) => chatMetadata[id]);
  if (!session) return children;
  const { provider, updatedAt } = session;
  return (
    <Tag
      href={`droidex:chat/${id}`}
      icon={Chat}
      mark={<HarnessMark provider={provider} />}
      title={chatDisplayTitle(session, meta)}
      detail={`${PROVIDER_LABELS[provider]} · ${sessionIsLive(session) ? 'Working' : formatRelativeTime(updatedAt)}`}
      onOpen={() => {
        dispatch({ type: 'SET_ACTIVE_SESSION', id });
        // It may be the one already open behind this chat, where nothing else would move.
        closeBotChat();
      }}
    >
      {children}
    </Tag>
  );
}

function ProjectTag({ id, children }: TagProps) {
  const dispatch = useStoreDispatch();
  const project = useProject(id);
  const busy = useStoreSelector(
    ({ sessions }) => project !== undefined && projectIsBusy(projectSessionIds(project), sessions),
  );
  if (!project) return children;
  return (
    <Tag
      href={`droidex:project/${id}`}
      icon={Project}
      mark={<Project className="size-icon-md" />}
      title={project.name}
      detail={busy ? 'Project · Working' : 'Project'}
      onOpen={() => {
        dispatch({ type: 'OPEN_PROJECT', projectId: id });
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

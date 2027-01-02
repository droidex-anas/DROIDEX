import type { ReactNode } from 'react';
import { Project } from '@droidex/icons';
import type { BotLook, ProjectView } from '@droidex/protocol';
import { useProject } from '../../../features/projects/client';
import { projectIsBusy, projectSessionIds } from '../../../features/projects/projectActivity';
import { workerPermissions } from '../../../features/projects/workerPermissions';
import { PROVIDER_LABELS } from '../../../features/providers/providerIdentity';
import { comeFromBot } from '../../../features/teammates/client';
import { TeammateFace } from '../../../features/teammates/TeammateFace';
import { useStoreDispatch, useStoreSelector, type AppState } from '../../../hooks/useStore';
import { chatDisplayTitle } from '../../../lib/chatMetadata';
import { sameSessionExceptTelemetry } from '../../../lib/sessions';
import {
  ACTIVITY_LABELS,
  chatActivitySignals,
  sessionActivityStatus,
  type ActivityStatus,
} from '../../../lib/sidebarActivity';
import { formatRelativeTime } from '../../../lib/time';
import { closeBotChat } from '../botChatOpen';
import { HarnessMark } from '../kit/BotCard';
import type { BotStatus } from '../kit/status';

/** The sidebar's states that are worth a mark here; in the others nothing goes on. */
const STATUS_OF: Partial<Record<ActivityStatus, BotStatus>> = {
  working: 'running',
  approval: 'needs-you',
  input: 'needs-you',
  plan: 'needs-you',
  failed: 'failed',
};
// Settling a chat only tidies the sidebar.
const NO_PREFERENCES = { settled: {}, reopened: [] };

/** One of the user's own chats or Projects, as the bot's screens show it. */
export interface UserChat {
  kind: 'chat' | 'project';
  title: string;
  mark: ReactNode;
  /** The teammate or agent it runs on, or that it is a Project. */
  about: string;
  /** Of the teammate at work in it. */
  look?: BotLook;
  /** Left out while nothing goes on in it. */
  status?: BotStatus;
  /** How it stands in a word or two, or when something last happened in it. */
  standing: string;
  open: () => void;
}

/** The chat by that id, unless the user deleted it, which leaves its record in the store. */
export function chatOf({ sessions, chatMetadata }: AppState, id: string) {
  const deleted = id in chatMetadata && chatMetadata[id].deletedAt !== undefined;
  return id in sessions && !deleted ? sessions[id] : undefined;
}

/** Reads a chat or Project where the sidebar does. One that is gone has nothing to show. */
export function useUserChat(id: string): UserChat | undefined {
  const dispatch = useStoreDispatch();
  const project = useProject(id);
  const session = useStoreSelector((state) => chatOf(state, id), sameSessionExceptTelemetry);
  const meta = useStoreSelector(({ chatMetadata }) => chatMetadata[id]);
  const activity = useStoreSelector((state) => {
    if (session)
      return sessionActivityStatus(session, chatActivitySignals(session, state, NO_PREFERENCES));
    return project && projectActivity(project, state);
  });
  const status = activity && STATUS_OF[activity];
  const standing = (updatedAt: number) =>
    status ? ACTIVITY_LABELS[activity] : formatRelativeTime(updatedAt);
  if (session) {
    const { provider, teammate, updatedAt } = session;
    return {
      kind: 'chat',
      title: chatDisplayTitle(session, meta),
      mark: teammate ? (
        <TeammateFace look={teammate.look} size={24} />
      ) : (
        <HarnessMark provider={provider} />
      ),
      about: teammate?.name ?? PROVIDER_LABELS[provider],
      look: teammate?.look,
      status,
      standing: standing(updatedAt),
      open: () => {
        if (teammate) comeFromBot();
        dispatch({ type: 'SET_ACTIVE_SESSION', id });
        // It may be the one already open behind this chat, where nothing else would move.
        closeBotChat();
      },
    };
  }
  if (project) {
    return {
      kind: 'project',
      title: project.name,
      mark: <Project className="size-icon-md" />,
      about: 'Project',
      status,
      standing: standing(project.updatedAt),
      open: () => {
        dispatch({ type: 'OPEN_PROJECT', projectId: id });
        closeBotChat();
      },
    };
  }
  return undefined;
}

function projectActivity(project: ProjectView, state: AppState): ActivityStatus {
  if (project.waiting.length > 0) return 'input';
  if (Object.keys(workerPermissions(state, project)).length > 0) return 'approval';
  return projectIsBusy(projectSessionIds(project), state.sessions) ? 'working' : 'ready';
}

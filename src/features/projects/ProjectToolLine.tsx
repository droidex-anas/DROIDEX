import type { ComponentProps } from 'react';
import { ToolLine } from '../../components/transcript/toolLine';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { conversationArgument, projectToolLabel } from './projectToolLabels';

/** A call to one of the app's project or chat tools, worded for a reader. */
export function ProjectToolLine({
  tool,
  ...line
}: { tool: string } & Omit<ComponentProps<typeof ToolLine>, 'label'>) {
  const { toolArgs } = line.event;
  const title = useStoreSelector((state) =>
    conversationTitle(state, conversationArgument(toolArgs)),
  );
  return <ToolLine {...line} label={projectToolLabel(tool, toolArgs, title) ?? undefined} />;
}

// An agent may name a thread by a prefix of its id. The project knows every
// thread's title, including ones this window holds no session for.
function conversationTitle(state: AppState, id: string): string {
  if (!id) return '';
  for (const project of state.projects) {
    const thread = project.threads.find((candidate) => candidate.appSessionId.startsWith(id));
    if (thread) return thread.title;
  }
  return Object.hasOwn(state.sessions, id) ? state.sessions[id].title : '';
}

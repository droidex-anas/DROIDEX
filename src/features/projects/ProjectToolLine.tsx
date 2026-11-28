import type { ComponentProps } from 'react';
import { ToolLine } from '../../components/transcript/toolLine';
import { useStoreSelector, type AppState } from '../../hooks/useStore';
import { conversationArgument, projectToolFailure, projectToolLabel } from './projectToolLabels';

/** A call to one of the app's project or chat tools, worded for a reader. */
export function ProjectToolLine({
  tool,
  ...line
}: { tool: string } & Omit<ComponentProps<typeof ToolLine>, 'label'>) {
  const { toolArgs } = line.event;
  const title = useStoreSelector((state) =>
    conversationTitle(state, conversationArgument(toolArgs)),
  );
  const label = projectToolLabel(tool, toolArgs, title);
  if (!label) return <ToolLine {...line} />;
  // The row already says what happened, so the raw arguments and JSON result
  // stay out of the chat unless the reader chose detailed density. A failure
  // shows its reason under the row.
  return (
    <ToolLine
      {...line}
      label={label}
      expandable={line.forceOpen === true}
      output={line.error ? projectToolFailure(line.output) : line.output}
    />
  );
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

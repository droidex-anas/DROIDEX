import { useContext } from 'react';
import { ListTodo } from '@droidex/icons';
import type { TranscriptEvent } from '@droidex/protocol';
import { LibraryArtifactChip } from '../../components/composer/LibraryArtifactChip';
import { MessageBody } from '../../components/MessageBody';
import { ProjectTranscript } from '../../components/transcript/projectTranscript';
import { CurrentProject } from './currentProject';
import { findTask } from './projectNames';
import { ProjectUpdateOutputs } from './projectUpdateOutputs';

/* What a Project lead posted to the user with notify_user: the lead's own
   words, read like a reply. One about a single task names it above, and what
   the Project saved to the Library since sits below. */
export function ProjectUpdate({
  call,
  result,
}: {
  call: TranscriptEvent;
  result: TranscriptEvent | undefined;
}) {
  const project = useContext(CurrentProject);
  const transcript = useContext(ProjectTranscript);
  const args: Record<string, unknown> =
    call.toolArgs && typeof call.toolArgs === 'object' ? { ...call.toolArgs } : {};
  const text = typeof args.text === 'string' ? args.text : '';
  const task = typeof args.task === 'string' ? args.task : undefined;
  if (result?.isError) {
    const why = transcript?.quietStep(call, result.text ?? '', true)?.why;
    return (
      <p className="text-body text-muted">
        {why ? `Didn't post an update — ${why}.` : "Didn't post an update."}
      </p>
    );
  }
  const title = task && project ? findTask(project, task)?.title : undefined;
  return (
    <div data-testid="project-update" className="flex flex-col gap-1">
      {title && (
        <span className="flex min-w-0 items-center gap-1.5 text-caption text-muted">
          <ListTodo aria-hidden="true" className="size-icon-sm shrink-0" />
          <span className="truncate">{title}</span>
        </span>
      )}
      <div className="text-prose text-primary">
        <MessageBody text={text} live={false} />
      </div>
      <ReplyOutputs id={call.id} />
    </div>
  );
}

/** What the Project saved to the Library that a lead's reply announces, one click from opening. */
export function ReplyOutputs({ id }: { id: string }) {
  const outputs = useContext(ProjectUpdateOutputs);
  const made = outputs?.byReply.get(id);
  if (!outputs || !made) return null;
  return (
    <div className="flex flex-wrap gap-1.5 pt-1">
      {made.map((artifact) => (
        <LibraryArtifactChip
          key={artifact.id}
          item={{ artifact }}
          openLabel={`Open ${artifact.title}`}
          onOpen={() => {
            outputs.open(artifact);
          }}
        />
      ))}
    </div>
  );
}

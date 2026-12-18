import { useState } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import { stripAnsi, toolArgString } from '../../lib/tools';
import { SkillIcon } from '../icons/SkillIcon';
import { Caret, InterruptedTag } from './primitives';
import { FailedMark, RowBody, RowLine, RowObject, RowToggle, RowVerb } from './row';
import { ToolCallCard } from './commandCard';

function skillName(args: unknown): string | undefined {
  return (
    toolArgString(args, 'skill') ?? toolArgString(args, 'skillName') ?? toolArgString(args, 'name')
  );
}

/* ── Skill invocation: the skill's rosette and name in the skill blue, with
   what it was asked as quiet text. The body shows what the skill answered —
   never the raw JSON arguments, which read as a terminal dump of the skill's
   whole prompt. ── */
export function SkillCard({
  event,
  output,
  images,
  error = false,
  interrupted = false,
  running = false,
  forceOpen = false,
}: {
  event: TranscriptEvent;
  output?: string;
  images?: string[];
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
  forceOpen?: boolean;
}) {
  const name = skillName(event.toolArgs);
  const detail = toolArgString(event.toolArgs, 'args');
  const out = output ? stripAnsi(output).trimEnd() : '';
  const collapsible = out.length > 0 || Boolean(images?.length);
  const [open, setOpen] = useState(false);
  const expanded = open || forceOpen;
  const label = (
    <>
      {error && !running ? <FailedMark /> : <SkillIcon className="size-icon-sm shrink-0" />}
      <RowVerb live={running} failed={error}>
        {error && !running ? "Couldn't run the skill" : 'Skill'}
      </RowVerb>
      {name ? <span className="min-w-0 truncate font-medium text-skill">{name}</span> : null}
      {detail ? <RowObject>{detail}</RowObject> : null}
    </>
  );
  const tags = interrupted && <InterruptedTag />;
  if (!collapsible) {
    return (
      <RowLine>
        {label}
        {tags}
      </RowLine>
    );
  }
  return (
    <div>
      <RowToggle
        open={expanded}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        {label}
        <Caret open={expanded} />
        {tags}
      </RowToggle>
      <RowBody open={expanded} scroll>
        <ToolCallCard output={out} images={images} error={error} />
      </RowBody>
    </div>
  );
}

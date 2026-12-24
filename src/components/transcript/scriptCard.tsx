import { useState, type ReactNode } from 'react';
import { SquareTerminal } from '@droidex/icons';
import type { TranscriptEvent } from '@droidex/protocol';
import { describeToolCall, isScriptTool, stripAnsi, toolArgString } from '../../lib/tools';
import { toolCallIndexKey } from '../../lib/transcriptIngestion';
import { highlightFence } from '../MarkdownCode';
import { ToolCallCard } from './commandCard';
import { Caret, Expand, InterruptedTag } from './primitives';
import {
  FailedMark,
  RowBody,
  RowEnd,
  RowObject,
  RowToggle,
  RowVerb,
  ToolOutput,
  ToolPanel,
} from './row';

/* A Droid script: one row that says what the script is for, the steps it took
   (each a call it made through `tools`) as ordinary rows, and what it printed
   and its source on request. While it runs, its steps show under the row. */

export interface ScriptStep {
  call: TranscriptEvent;
  result?: TranscriptEvent;
}

/** The calls scripts in view made as their steps, by script call, apart from
 *  the events the feed lays out as rows of their own. Ids pair as the feed
 *  pairs them: a step joins the latest script call with its parent id, and a
 *  result the latest call with its id, so a reused id never takes another
 *  call's output. Ids are only unique within the source that issued them. */
export function splitScriptSteps(events: TranscriptEvent[]): {
  shown: TranscriptEvent[];
  stepsOf: Map<TranscriptEvent, ScriptStep[]>;
} {
  const stepsOf = new Map<TranscriptEvent, ScriptStep[]>();
  if (!events.some((e) => e.kind === 'tool_call' && isScriptTool(e.toolName)))
    return { shown: events, stepsOf };
  const key = (e: TranscriptEvent, id: string) => toolCallIndexKey(e.sourceSessionId, id);
  const scriptById = new Map<string, TranscriptEvent>();
  const stepById = new Map<string, ScriptStep>();
  const shown: TranscriptEvent[] = [];
  for (const e of events) {
    const id = e.toolUseId ? key(e, e.toolUseId) : undefined;
    const script =
      e.kind === 'tool_call' && e.parentToolUseId
        ? scriptById.get(key(e, e.parentToolUseId))
        : undefined;
    if (id && script) {
      const step = { call: e };
      stepById.set(id, step);
      const bucket = stepsOf.get(script);
      if (bucket) bucket.push(step);
      else stepsOf.set(script, [step]);
      continue;
    }
    if (id && e.kind === 'tool_call') {
      stepById.delete(id);
      if (isScriptTool(e.toolName)) scriptById.set(id, e);
    }
    const step = id && e.kind === 'tool_result' ? stepById.get(id) : undefined;
    if (step) step.result = e;
    else shown.push(e);
  }
  return { shown, stepsOf };
}

// What the script printed, or its source: behind a line of its own, because the
// steps already say what happened.
function ScriptDetail({
  label,
  text,
  initiallyOpen,
  children,
}: {
  label: string;
  text: string;
  initiallyOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const lines = text.split('\n').length;
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        <span className="text-muted">{label}</span>
        {text && (
          <span className="text-caption text-muted tabular-nums">
            {lines === 1 ? '1 line' : `${String(lines)} lines`}
          </span>
        )}
        <Caret open={open} />
      </RowToggle>
      <RowBody open={open} under="flush" scroll>
        {children}
      </RowBody>
    </div>
  );
}

export function ScriptLine({
  event,
  steps,
  output,
  images,
  error = false,
  interrupted = false,
  running = false,
  forceOpen = false,
  children,
}: {
  event: TranscriptEvent;
  steps: ScriptStep[];
  output?: string;
  images?: string[];
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
  forceOpen?: boolean;
  /** The steps, as the rows the rest of the chat uses. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const expanded = open || forceOpen;
  const failed = error && !running;
  const call = describeToolCall(event.toolName, event.toolArgs, { output, failed });
  const source = toolArgString(event.toolArgs, 'script')?.trimEnd() ?? '';
  const out = output ? stripAnsi(output).trimEnd() : '';
  const failedSteps = steps.filter((step) => step.result?.isError).length;
  return (
    <div>
      <RowToggle
        open={expanded}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        {failed ? (
          <FailedMark />
        ) : (
          <SquareTerminal aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
        )}
        <RowVerb live={running} failed={failed}>
          {running ? call.liveVerb : call.verb}
        </RowVerb>
        {call.object && <RowObject title={call.object}>{call.object}</RowObject>}
        <Caret open={expanded} />
        {interrupted && <InterruptedTag />}
        {steps.length > 0 && (
          <RowEnd>
            <span className="text-caption text-muted tabular-nums">
              {steps.length === 1 ? '1 step' : `${String(steps.length)} steps`}
              {failedSteps > 0 && ` · ${String(failedSteps)} failed`}
            </span>
          </RowEnd>
        )}
      </RowToggle>
      <Expand open={steps.length > 0 && (running || expanded)}>
        <div className="space-y-2.5 pl-5 pt-2.5">{children}</div>
      </Expand>
      <Expand open={expanded}>
        <div className="space-y-2.5 pl-5 pt-2.5">
          {(out !== '' || Boolean(images?.length) || failed) && (
            <ScriptDetail label="Output" text={out} initiallyOpen={steps.length === 0 || failed}>
              <ToolCallCard output={out} images={images} error={failed} interrupted={interrupted} />
            </ScriptDetail>
          )}
          {source && (
            <ScriptDetail
              label="Script"
              text={source}
              initiallyOpen={steps.length === 0 && !out && !failed}
            >
              <ToolPanel>
                <ToolOutput className="text-secondary">
                  {highlightFence('language-javascript', source) ?? source}
                </ToolOutput>
              </ToolPanel>
            </ScriptDetail>
          )}
        </div>
      </Expand>
    </div>
  );
}

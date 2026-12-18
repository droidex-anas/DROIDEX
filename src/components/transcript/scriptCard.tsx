import { useState } from 'react';
import { Check, CircleDashed, Code, Spinner, SquareTerminal } from '@droidex/icons';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  describeToolCall,
  isScriptTool,
  shellCommandOf,
  stripAnsi,
  toolArgString,
} from '../../lib/tools';
import { toolCallIndexKey } from '../../lib/transcriptIngestion';
import { highlightFence } from '../MarkdownCode';
import { cn } from '../ui/cn';
import { ToolCallCard } from './commandCard';
import { Caret, Expand, InterruptedTag } from './primitives';
import {
  FailedMark,
  RowBody,
  RowEnd,
  RowLine,
  RowObject,
  RowToggle,
  RowVerb,
  ToolOutput,
  ToolPanel,
} from './row';

/* A Droid script: one row that says what the script is for, the steps it took
   (each a call it made through `tools`), what it printed, and its source on
   request. While it runs, its latest steps show live under the row. */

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

type StepState = 'running' | 'done' | 'failed' | 'stopped';

function stepState(step: ScriptStep, scriptRunning: boolean): StepState {
  if (step.result) return step.result.isError ? 'failed' : 'done';
  return scriptRunning ? 'running' : 'stopped';
}

const STEP_TEXT: Record<StepState, string> = {
  running: 'shimmer-text',
  done: 'text-secondary',
  failed: 'text-muted',
  stopped: 'text-muted',
};

function StepMark({ state }: { state: StepState }) {
  const icon = 'size-icon-sm shrink-0 text-muted';
  if (state === 'failed') return <FailedMark />;
  if (state === 'running')
    return <Spinner aria-hidden="true" className={cn(icon, 'motion-safe:animate-spin-slow')} />;
  if (state === 'stopped') return <CircleDashed aria-hidden="true" className={icon} />;
  return <Check aria-hidden="true" className={icon} />;
}

// A step reads as what the script said it was for, else as the call it made.
function stepLabel(call: TranscriptEvent, running: boolean): string {
  const summary =
    toolArgString(call.toolArgs, 'summary') ?? toolArgString(call.toolArgs, 'description');
  if (summary?.trim()) return summary.trim();
  const label = describeToolCall(call.toolName, call.toolArgs);
  return [running ? label.liveVerb : label.verb, label.object].filter(Boolean).join(' ');
}

// `scroll` when the step opens outside the script's own region, as in the live list.
function StepRow({
  step,
  scriptRunning,
  scroll,
}: {
  step: ScriptStep;
  scriptRunning: boolean;
  scroll: boolean;
}) {
  const [open, setOpen] = useState(false);
  const state = stepState(step, scriptRunning);
  const command = shellCommandOf(step.call.toolArgs);
  const output = step.result?.text ?? '';
  const images = step.result?.images;
  const line = (
    <>
      <StepMark state={state} />
      <span className={cn('min-w-0 truncate', STEP_TEXT[state])}>
        {stepLabel(step.call, state === 'running')}
      </span>
    </>
  );
  if (!command && !output.trim() && !images?.length) return <RowLine>{line}</RowLine>;
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        {line}
        <Caret open={open} />
      </RowToggle>
      <RowBody open={open} scroll={scroll}>
        <ToolCallCard
          code={command}
          prompt={Boolean(command)}
          output={output}
          {...(images ? { images } : {})}
          error={state === 'failed'}
          running={state === 'running'}
        />
      </RowBody>
    </div>
  );
}

function StepList({
  steps,
  scriptRunning,
  scroll = false,
  earlier = 0,
}: {
  steps: ScriptStep[];
  scriptRunning: boolean;
  scroll?: boolean;
  /** Steps before these that are not shown. */
  earlier?: number;
}) {
  return (
    <div className="space-y-1.5">
      {earlier > 0 && (
        <p className="pl-5 text-caption text-muted tabular-nums">
          {earlier === 1 ? '1 earlier step' : `${String(earlier)} earlier steps`}
        </p>
      )}
      {steps.map((step) => (
        <StepRow key={step.call.id} step={step} scriptRunning={scriptRunning} scroll={scroll} />
      ))}
    </div>
  );
}

function ScriptSource({ code, initiallyOpen }: { code: string; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const lines = code.split('\n').length;
  return (
    <div>
      <RowToggle
        open={open}
        onToggle={() => {
          setOpen((o) => !o);
        }}
      >
        <Code aria-hidden="true" className="size-icon-sm shrink-0 text-muted" />
        <span className="text-muted">Script</span>
        <span className="text-caption text-muted tabular-nums">
          {lines === 1 ? '1 line' : `${String(lines)} lines`}
        </span>
        <Caret open={open} />
      </RowToggle>
      <RowBody open={open}>
        <ToolPanel>
          <ToolOutput className="text-secondary">
            {highlightFence('language-javascript', code) ?? code}
          </ToolOutput>
        </ToolPanel>
      </RowBody>
    </div>
  );
}

const LIVE_STEPS_SHOWN = 3;

export function ScriptLine({
  event,
  steps,
  output,
  images,
  error = false,
  interrupted = false,
  running = false,
  forceOpen = false,
}: {
  event: TranscriptEvent;
  steps: ScriptStep[];
  output?: string;
  images?: string[];
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
  forceOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const expanded = open || forceOpen;
  const failed = error && !running;
  const call = describeToolCall(event.toolName, event.toolArgs, { output, failed });
  const source = toolArgString(event.toolArgs, 'script')?.trimEnd() ?? '';
  const out = output ? stripAnsi(output).trimEnd() : '';
  const failedSteps = steps.filter((step) => step.result?.isError).length;
  const live = running && !expanded && steps.length > 0;
  const shownLive = steps.slice(-LIVE_STEPS_SHOWN);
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
      <Expand open={live}>
        <div className="mt-1.5 pl-5">
          <StepList
            steps={shownLive}
            scriptRunning={running}
            scroll
            earlier={steps.length - shownLive.length}
          />
        </div>
      </Expand>
      <RowBody open={expanded} scroll>
        <div className="space-y-2">
          {steps.length > 0 && <StepList steps={steps} scriptRunning={running} />}
          {(out !== '' || Boolean(images?.length) || failed) && (
            <ToolCallCard output={out} images={images} error={failed} interrupted={interrupted} />
          )}
          {source && (
            <ScriptSource code={source} initiallyOpen={steps.length === 0 && !out && !failed} />
          )}
        </div>
      </RowBody>
    </div>
  );
}

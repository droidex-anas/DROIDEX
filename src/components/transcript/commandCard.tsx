import { SquareTerminal } from '@droidex/icons';
import { useContext, useState } from 'react';
import { isCommandStillRunning, LiveProcessesContext } from './liveProcessesContext';
import { stripAnsi } from '../../lib/tools';
import { TranscriptImage } from '../media/TranscriptImage';
import { Caret, ErrorTag, InterruptedTag, linkify } from './primitives';
import { RowBody, RowLine, RowObject, RowToggle, RowVerb, ToolOutput, ToolPanel } from './row';

function useCommandStillRunning(command: string): boolean {
  return isCommandStillRunning(command, useContext(LiveProcessesContext));
}

const NO_IMAGES: string[] = [];

/* ── Terminal-style body shared by every tool call: what was called, then
   what came back, in the same bordered panel language as expanded diffs. No
   header chrome — the heading (a `$` prompt for a shell call, the arguments
   for any other tool) says what this is. ── */
export function ToolCallCard({
  heading,
  output,
  images = NO_IMAGES,
  error = false,
  interrupted = false,
  running = false,
}: {
  heading: React.ReactNode;
  output?: string;
  /** The pictures the tool answered with, as saved files, shown above its text. */
  images?: string[];
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
}) {
  const out = output ? stripAnsi(output).trimEnd() : '';
  return (
    <ToolPanel className="group relative text-code">
      {heading}
      {running && <span className="shimmer-text text-body-strong">Running</span>}
      {interrupted && <InterruptedTag />}
      {images.length > 0 && (
        <div className="mt-2 first:mt-0">
          {images.map((image, index) => (
            // One result can carry the same picture twice.
            <TranscriptImage key={`${String(index)}-${image}`} reference={image} />
          ))}
        </div>
      )}
      {out && (
        <ToolOutput tone={error ? 'danger' : 'muted'} className="mt-2 first:mt-0">
          {error ? out : linkify(out)}
        </ToolOutput>
      )}
    </ToolPanel>
  );
}

export function CommandCard({
  command,
  output,
  images,
  error = false,
  interrupted = false,
  running = false,
}: {
  command: string;
  output?: string;
  images?: string[];
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
}) {
  const alive = useCommandStillRunning(command);
  return (
    <ToolCallCard
      heading={
        <div className="flex gap-2 break-words font-mono">
          <span className={`select-none ${error ? 'text-danger' : 'text-muted'}`}>$</span>
          <span className="whitespace-pre-wrap text-primary">{command}</span>
        </div>
      }
      output={output}
      images={images}
      error={error}
      interrupted={interrupted}
      running={running || alive}
    />
  );
}

/* ── One-line form of a shell call: "› Ran cmd", expanding to the full
   CommandCard. This is how exec tools render at the compact and balanced
   densities; a failed call carries the error tag on the line itself. ── */
export function CommandLine({
  command,
  output,
  images,
  error = false,
  interrupted = false,
  running = false,
  forceOpen = false,
}: {
  command: string;
  output?: string;
  images?: string[];
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
  forceOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const alive = useCommandStillRunning(command);
  const expanded = open || forceOpen;
  const live = running || alive;
  const label = (
    <>
      <SquareTerminal className="size-icon-sm shrink-0 text-muted" />
      <RowVerb live={live}>{live ? 'Running' : 'Ran'}</RowVerb>
      <RowObject>{command}</RowObject>
    </>
  );
  // Captured output stays reachable even while the call is still running.
  if (running && !output && !images?.length) {
    return <RowLine>{label}</RowLine>;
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
        {interrupted ? <InterruptedTag /> : error && <ErrorTag />}
      </RowToggle>
      <RowBody open={expanded}>
        <CommandCard command={command} output={output} images={images} error={error} />
      </RowBody>
    </div>
  );
}

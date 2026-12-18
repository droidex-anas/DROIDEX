import { SquareTerminal } from '@droidex/icons';
import { useContext, useState, type ReactNode } from 'react';
import { isCommandStillRunning, LiveProcessesContext } from './liveProcessesContext';
import { stripAnsi } from '../../lib/tools';
import { TranscriptImage } from '../media/TranscriptImage';
import { Button } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../ui/cn';
import { Caret, InterruptedTag, linkify } from './primitives';
import {
  FailedMark,
  RowBody,
  RowLine,
  RowObject,
  RowToggle,
  RowVerb,
  ToolOutput,
  ToolPanel,
} from './row';

function useCommandStillRunning(command: string): boolean {
  return isCommandStillRunning(command, useContext(LiveProcessesContext));
}

const NO_IMAGES: string[] = [];
const LINES_SHOWN = 12;
const CHARS_SHOWN = 4_000;

// Harnesses lead a failed command's output with its exit status: Claude's
// "Exit code 1", Droid's "Exit code: 1", Codex's "Process exited with code 1".
const EXIT_LINE =
  /^(?:[ \t]*\r?\n)*[ \t]*(?:error:[ \t]*)?(?:process exited with code|exit code:?)[ \t]*(-?\d+)[ \t]*(?:\r?\n|$)/i;

/* ── The terminal card every call that ran something shares: what ran on one
   line in `code` with a quiet status at its end, then what came back, clamped
   until "Show all". Tone and space only; a failure is a status, not red. ── */
export function ToolCallCard({
  code,
  prompt = false,
  output,
  images = NO_IMAGES,
  error = false,
  exitCode,
  signal,
  truncated = false,
  preserveAnsiBreaks = false,
  interrupted = false,
  running = false,
}: {
  /** What ran; absent when the card is only output. */
  code?: string;
  /** Leads the code with a shell's `$`. */
  prompt?: boolean;
  output?: string;
  /** The pictures the tool answered with, as saved files, shown above its text. */
  images?: string[];
  error?: boolean;
  exitCode?: number | null;
  signal?: string;
  truncated?: boolean;
  preserveAnsiBreaks?: boolean;
  interrupted?: boolean;
  running?: boolean;
}) {
  const [all, setAll] = useState(false);
  // Secret output was masked before escape sequences were removed.
  const text = output ? stripAnsi(output, preserveAnsiBreaks ? ' ' : '').trimEnd() : '';
  const exit = EXIT_LINE.exec(text);
  const out = exit ? text.slice(exit[0].length) : text;
  const shown = all ? out : out.slice(0, CHARS_SHOWN).split('\n', LINES_SHOWN).join('\n');
  // Code longer than a line in the chat column is cut until "Show all" too.
  const more = !all && (shown.length < out.length || /\n|.{90}/.test(code ?? ''));
  const failed = error || Boolean(exitCode);
  let status: ReactNode = null;
  if (running) status = <span className="shimmer-text font-medium">Running</span>;
  else if (interrupted) status = <InterruptedTag />;
  else if (signal) status = `Stopped by ${signal}`;
  else if (failed) {
    const exited = exitCode ?? exit?.[1];
    status = exited === undefined ? 'Failed' : `Exit code ${String(exited)}`;
  }
  return (
    <ToolPanel className="text-code">
      {(code ?? status) && (
        <div className="flex min-w-0 items-baseline gap-2 font-mono">
          {prompt && <span className="select-none text-muted">$</span>}
          <Tooltip label={code} className="block min-w-0 flex-1" disabled={!code || all}>
            <span
              className={cn(
                'block text-primary',
                all ? 'whitespace-pre-wrap break-words' : 'truncate',
              )}
            >
              {all ? code : code?.split('\n')[0]}
            </span>
          </Tooltip>
          {status && <span className="shrink-0 font-sans text-caption text-muted">{status}</span>}
        </div>
      )}
      {images.length > 0 && (
        <div className="mt-2 first:mt-0">
          {images.map((image, index) => (
            // One result can carry the same picture twice.
            <TranscriptImage key={`${String(index)}-${image}`} reference={image} />
          ))}
        </div>
      )}
      {shown.trim() && (
        <ToolOutput className="mt-2 max-h-none overflow-visible first:mt-0">
          {linkify(shown)}
        </ToolOutput>
      )}
      {more && (
        <Button
          variant="ghost"
          size="sm"
          className="-mb-1 -ml-2.5 mt-1"
          onClick={() => {
            setAll(true);
          }}
        >
          Show all
        </Button>
      )}
      {truncated && <p className="mt-2 font-sans text-caption text-muted">Output cut at 64 KB</p>}
    </ToolPanel>
  );
}

export function CommandCard({
  command,
  output,
  images,
  error = false,
  exitCode,
  interrupted = false,
  running = false,
}: {
  command: string;
  output?: string;
  images?: string[];
  error?: boolean;
  exitCode?: number | null;
  interrupted?: boolean;
  running?: boolean;
}) {
  const alive = useCommandStillRunning(command);
  return (
    <ToolCallCard
      code={command}
      prompt
      output={output}
      images={images}
      error={error}
      exitCode={exitCode}
      interrupted={interrupted}
      running={running || alive}
    />
  );
}

/* ── One-line form of a shell call: "› Ran cmd", expanding to the full
   CommandCard. This is how exec tools render at the compact and balanced
   densities; a failed call carries the quiet failure glyph on the line. ── */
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
  const failed = error && !live;
  const label = (
    <>
      {failed ? <FailedMark /> : <SquareTerminal className="size-icon-sm shrink-0 text-muted" />}
      <RowVerb live={live} failed={failed}>
        {live ? 'Running' : 'Ran'}
      </RowVerb>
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
        {interrupted && <InterruptedTag />}
      </RowToggle>
      <RowBody open={expanded} scroll>
        <CommandCard
          command={command}
          output={output}
          images={images}
          error={error}
          interrupted={interrupted}
        />
      </RowBody>
    </div>
  );
}

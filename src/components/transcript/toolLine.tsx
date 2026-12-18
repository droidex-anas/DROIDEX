import type { IconComponent } from '@droidex/icons';
import { lazy, useContext, useState } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  describeToolCall,
  droidexTool,
  isScriptTool,
  namesEveryLoadedTool,
  stripAnsi,
  toolArgString,
  type ToolCallLabel,
} from '../../lib/tools';
import type { OpenReviewFileHandler } from '../../lib/reviewFocus';
import { compactPath } from '../../lib/pathDisplay';
import { LazyBoundary } from '../ui/LazyBoundary';
import { Caret, ChatSkeleton, InterruptedTag } from './primitives';
import { FailedMark, FailedRow, FailureMessage, RowBody, RowLine, RowObject, RowVerb } from './row';
import { ToolCallCard } from './commandCard';
import { LinkBadge } from './LinkBadge';
import { TranscriptImage } from '../media/TranscriptImage';
import { ProjectTranscript } from './projectTranscript';
import { useToolSourceMark } from './toolSourceMark';

// What a call was asked and answered, in words; loaded when a row first opens.
const ToolDetail = lazy(() => import('./toolDetail'));

// The row's object: a path opens in Review when the transcript can, anything
// else is plain text. Paths compact to their tail with the directory dimmed so
// the file name carries the line.
function ToolTarget({
  call,
  onOpenReviewFile,
}: {
  call: ToolCallLabel;
  onOpenReviewFile?: OpenReviewFileHandler;
}) {
  if (call.objectKind === 'none') return null;
  if (call.objectKind !== 'path') {
    return <RowObject title={call.object}>{call.object}</RowObject>;
  }
  const shown = compactPath(call.object);
  const slash = shown.lastIndexOf('/');
  const dir = slash >= 0 ? shown.slice(0, slash + 1) : '';
  const name = slash >= 0 ? shown.slice(slash + 1) : shown;
  const parts = (
    <>
      {dir && <span className="text-muted/50">{dir}</span>}
      <span className="text-muted transition-colors group-hover/path:text-primary">{name}</span>
    </>
  );
  if (!onOpenReviewFile) return <span className="min-w-0 truncate">{parts}</span>;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onOpenReviewFile(call.object);
      }}
      title={`Open ${call.object} in Review`}
      className="group/path min-w-0 truncate text-left"
    >
      {parts}
    </button>
  );
}

// One tool call as a sentence: "Read src/app.tsx", "Searched src", or a
// readable tool name. In flight the verb shimmers in its live form; a body
// (captured output or the error) sits behind the caret. `summaryRow` is
// always-visible content belonging to the row (the files a call touched), laid
// out between the header and the body so opening the body never moves it. When
// the summary row already carries the target (as a chip), `hideTarget` keeps
// it from appearing twice.
//
// `expandable: false` is the visual-only mode used by the file rows: no caret
// and no detail, because the chips and the Review panel are the
// detail. An error or pictures still surface inline since nothing else
// carries them. `label` overrides the derived verb/target for a row that
// speaks for several calls at once.
export function ToolLine({
  event,
  output,
  images,
  error = false,
  interrupted = false,
  running = false,
  forceOpen = false,
  onOpenReviewFile,
  summaryRow,
  hideTarget = false,
  expandable = true,
  label,
  icon: Icon,
}: {
  event: TranscriptEvent;
  output?: string;
  images?: string[];
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
  forceOpen?: boolean;
  onOpenReviewFile?: OpenReviewFileHandler;
  summaryRow?: React.ReactNode;
  hideTarget?: boolean;
  expandable?: boolean;
  label?: ToolCallLabel;
  icon?: IconComponent;
}) {
  const project = useContext(ProjectTranscript);
  const call =
    label ??
    describeToolCall(event.toolName, event.toolArgs, { output, failed: error }, project?.labelTool);
  const hasArgs =
    event.toolArgs !== null &&
    typeof event.toolArgs === 'object' &&
    Object.keys(event.toolArgs).length > 0;
  const tool = droidexTool(event.toolName);
  const out = output ? stripAnsi(output, tool?.tool === 'secret_run' ? ' ' : '').trimEnd() : '';
  // A Script call shows its JavaScript as written, beside its output.
  const scriptSource = isScriptTool(event.toolName)
    ? toolArgString(event.toolArgs, 'script')?.trimEnd()
    : undefined;
  const [open, setOpen] = useState(false);
  // A previous render can be empty while the call still awaits its output.
  const [emptyDetail, setEmptyDetail] = useState<{
    output?: string;
    images?: string[];
    running: boolean;
  }>();
  const detailEmpty =
    emptyDetail?.running === running &&
    emptyDetail.output === output &&
    emptyDetail.images === images;
  const expanded = (open || forceOpen) && !detailEmpty;
  // A row opens when there is more to see than its line: an answer, pictures,
  // a Script's source, or the brief or message one of DROIDEX's own tools
  // carries while it runs. Detailed density opens every call to its arguments.
  const collapsible =
    expandable &&
    !detailEmpty &&
    // A row that names every tool it loaded has said all there is.
    !(namesEveryLoadedTool(event.toolName, event.toolArgs) && !error) &&
    (out.length > 0 ||
      Boolean(images?.length) ||
      Boolean(scriptSource) ||
      (hasArgs && tool !== undefined));
  const hasBody = expandable && (collapsible || (forceOpen && hasArgs));
  // In visual-only mode a failure has no body to hide in, so it shows inline;
  // pictures always render, they are content rather than detail.
  const inlineError = !expandable && error && out.length > 0;
  const inlineImages = !expandable ? (images ?? []) : [];
  // An MCP tool wears its server's mark instead of spelling its source.
  const mark = useToolSourceMark(call.source);
  // A Project says its own steps: a failure that stood as what it couldn't do and why.
  const quiet = interrupted || running ? undefined : project?.quietStep(event, out, error);
  if (quiet && error) return <FailedRow verb={quiet.said} message={quiet.why ?? ''} />;
  if (quiet) {
    return (
      <RowLine>
        <span className="min-w-0 text-muted">{quiet.said}</span>
      </RowLine>
    );
  }
  const verb = (
    <span className="flex shrink-0 items-center">
      {mark && <LinkBadge link={mark} />}
      {!mark && Icon && <Icon className="mr-1.5 size-icon-sm text-muted" />}
      {error && !running && (
        <span className="mr-1.5 flex">
          <FailedMark />
        </span>
      )}
      <RowVerb live={running} failed={error}>
        {running ? call.liveVerb : call.verb}
      </RowVerb>
    </span>
  );
  const toggle = () => {
    setOpen((o) => !o);
  };
  let body: React.ReactNode;
  if (scriptSource)
    body = <ToolCallCard code={scriptSource} output={out} images={images} error={error} />;
  else
    body = (
      <LazyBoundary
        loading={<ChatSkeleton />}
        error={
          <FailureMessage text="This step's detail didn't load. Reload the window to try again." />
        }
      >
        <ToolDetail
          event={event}
          output={out}
          images={images}
          error={error}
          interrupted={interrupted}
          onEmpty={() => {
            if (!detailEmpty) setEmptyDetail({ output, images, running });
          }}
        />
      </LazyBoundary>
    );
  return (
    <div>
      <RowLine>
        {collapsible ? (
          <button
            type="button"
            onClick={toggle}
            aria-expanded={expanded}
            className="flex shrink-0 items-center text-left"
          >
            {verb}
          </button>
        ) : (
          verb
        )}
        {!hideTarget && <ToolTarget call={call} onOpenReviewFile={onOpenReviewFile} />}
        {call.source && !mark && <span className="shrink-0 text-muted/60">· {call.source}</span>}
        {collapsible && (
          // The verb is the accessible toggle; the chevron repeats it for the pointer.
          <button type="button" tabIndex={-1} aria-hidden="true" onClick={toggle}>
            <Caret open={expanded} />
          </button>
        )}
        {interrupted && <InterruptedTag />}
      </RowLine>
      {summaryRow}
      {hasBody && (
        <RowBody open={expanded} scroll>
          {body}
        </RowBody>
      )}
      {inlineError && (
        <div className="mt-1.5">
          <FailureMessage text={out} />
        </div>
      )}
      {inlineImages.map((image, index) => (
        <div key={`${String(index)}-${image}`} className="mt-1.5">
          <TranscriptImage reference={image} />
        </div>
      ))}
    </div>
  );
}

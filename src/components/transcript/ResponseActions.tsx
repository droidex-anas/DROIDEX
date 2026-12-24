import { lazy, Suspense, useContext, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, CircleCheckFilled, Copy, GitFork, Quote, X } from '@droidex/icons';
import { ChatDraftContext, withQuote } from '../../features/composer-drafts/chatDraft';
import { useRelativeTimeNow } from '../../hooks/useRelativeTimeNow';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { Tooltip } from '../ui/Tooltip';
import type { AnchorPoint } from '../ui/usePopoverPosition';
import { useCopiedFlash } from './primitives';
import { formatResponseTime } from './messageTime';

const QuoteReply = lazy(() => import('../composer/QuoteReply'));

const HOUR_MS = 60 * 60 * 1000;

const detailFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' });

function MessageTime({ ts, label }: { ts: number; label?: string }) {
  return (
    <time
      dateTime={new Date(ts).toISOString()}
      title={detailFormat.format(ts)}
      className="select-none whitespace-nowrap px-1.5 text-caption tabular-nums text-muted opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100"
    >
      {label ?? formatResponseTime(ts, Date.now())}
    </time>
  );
}

// A prompt from the last hour says how long ago the agent took it in: "just
// now", then "12m ago". Only those keep a clock running. A clock set ahead of
// this one shows the time instead.
function isRecent(ago: number): boolean {
  return ago >= 0 && ago < HOUR_MS;
}

function PromptTime({ ts }: { ts: number }) {
  return isRecent(Date.now() - ts) ? <RecentPromptTime ts={ts} /> : <MessageTime ts={ts} />;
}

function RecentPromptTime({ ts }: { ts: number }) {
  const now = useRelativeTimeNow(ts + HOUR_MS);
  const ago = now - ts;
  if (!isRecent(ago)) return <MessageTime ts={ts} />;
  const minutes = Math.floor(ago / 60_000);
  return <MessageTime ts={ts} label={minutes < 1 ? 'just now' : `${String(minutes)}m ago`} />;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const { copied, copy } = useCopiedFlash();
  return (
    <Tooltip label={copied ? 'Copied' : 'Copy'}>
      <Button
        variant="ghost"
        size="sm"
        icon={copied ? CircleCheckFilled : Copy}
        aria-label={label}
        onClick={() => {
          copy(text);
        }}
      />
    </Tooltip>
  );
}

function QuoteButton({ text }: { text: string }) {
  const editDraft = useContext(ChatDraftContext);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Unset until it is first pressed, so a chat loads no reply box for its rows.
  const [at, setAt] = useState<AnchorPoint>();
  const [open, setOpen] = useState(false);
  if (!editDraft) return null;
  return (
    <>
      <Tooltip label="Quote">
        <Button
          ref={buttonRef}
          variant="ghost"
          size="sm"
          icon={Quote}
          aria-label="Quote response"
          onClick={(event) => {
            const { left, bottom } = event.currentTarget.getBoundingClientRect();
            setAt({ x: left, y: bottom });
            setOpen(true);
          }}
        />
      </Tooltip>
      {at && (
        <Suspense fallback={null}>
          <QuoteReply
            open={open}
            onClose={() => {
              setOpen(false);
            }}
            anchorRef={buttonRef}
            anchorPoint={at}
            quote={text}
            onDone={(reply) => {
              editDraft(buttonRef.current, withQuote(text, reply));
              setOpen(false);
            }}
          />
        </Suspense>
      )}
    </>
  );
}

// Hangs under the bubble's right edge without reserving a row, so prompts keep
// their spacing; the time and actions appear on hover or focus. A steer the
// model has not taken in yet says so at rest, and can be sent now.
export function PromptActions({
  text,
  ts,
  received = false,
  onSendNow,
  onWithdraw,
}: {
  /** What Copy copies; empty for a prompt that is only files. */
  text: string;
  /** The bubble above is one you received, so they start under it, past the sender's face. */
  received?: boolean;
  ts?: number | undefined;
  onSendNow?: (() => void) | undefined;
  /** Takes a steer back into the composer, where the harness can still drop it. */
  onWithdraw?: (() => void) | undefined;
}) {
  return (
    <div
      className={cn(
        'absolute top-full mt-0.5 flex h-control-sm items-center',
        received ? 'left-10 flex-row-reverse' : 'right-0',
      )}
    >
      <div className="pointer-events-none flex items-center opacity-0 transition-opacity duration-150 delay-300 focus-within:pointer-events-auto focus-within:opacity-100 focus-within:delay-0 group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 group-hover/msg:delay-0">
        {ts !== undefined ? <PromptTime ts={ts} /> : null}
        {text ? <CopyButton text={text} label="Copy prompt" /> : null}
        {onWithdraw ? (
          <Tooltip label="Edit before sending">
            <Button
              variant="ghost"
              size="sm"
              icon={X}
              aria-label="Take back to edit"
              onClick={onWithdraw}
            />
          </Tooltip>
        ) : null}
        {onSendNow ? (
          <Tooltip label="Send now">
            <Button
              variant="ghost"
              size="sm"
              icon={ArrowUp}
              aria-label="Send now"
              onClick={onSendNow}
            />
          </Tooltip>
        ) : null}
      </div>
      {onSendNow ? (
        <span className="select-none px-1.5 text-caption text-muted">Unread</span>
      ) : null}
    </div>
  );
}

// The settled final response's own row: Copy, Quote, Fork (copies the chat through
// this response), and when it finished.
export function ResponseActions({
  text,
  ts,
  onFork,
  forking = false,
  children,
}: {
  text: string;
  ts: number;
  onFork?: () => void;
  forking?: boolean;
  /** What the chat is doing since this response, ahead of its time. */
  children?: ReactNode;
}) {
  return (
    // Pulled left so the first icon lines up with the response text.
    <div className="-ml-1.5 mt-1.5 flex h-control-sm items-center gap-1">
      <CopyButton text={text} label="Copy response" />
      <QuoteButton text={text} />
      {onFork ? (
        <Tooltip label={forking ? 'Forking…' : 'Fork into a new chat'}>
          <Button
            variant="ghost"
            size="sm"
            icon={GitFork}
            aria-label="Fork chat"
            loading={forking}
            disabled={forking}
            onClick={onFork}
          />
        </Tooltip>
      ) : null}
      {children}
      <MessageTime ts={ts} />
    </div>
  );
}

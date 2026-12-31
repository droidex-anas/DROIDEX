import { useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { Plus, X } from '@droidex/icons';
import { Button } from '../../ui/Button';
import { useEscapeLayer } from '../../ui/useEscapeLayer';

/** A line you write in by pressing it. Without a text yet, it adds one. */
export function NoteLine({
  name,
  limit,
  text = '',
  where,
  onSave,
  onForget,
}: {
  /** Whose note it is, the one who may change it while you write. */
  name: string;
  /** The most characters it holds. */
  limit: number;
  text?: string;
  /** Where it holds, when not everywhere. */
  where?: string;
  /** Says whether it was saved. */
  onSave: (text: string) => Promise<boolean>;
  onForget?: () => void;
}) {
  /** What you are writing, and what was there when you began: it may be changed meanwhile. */
  const [edit, setEdit] = useState<{ from: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const line = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const next = edit?.text.trim();
  const written = next !== undefined && next !== '' && next !== edit?.from;
  /** A change of theirs came in while you wrote, and only you can say which one stays. */
  const crossed = written && !saving && text !== edit?.from;

  const close = () => {
    const writing = document.activeElement === field.current;
    flushSync(() => {
      setEdit(null);
    });
    if (writing) line.current?.focus();
  };
  const settle = async () => {
    if (saving) return;
    if (written) {
      setSaving(true);
      const saved = await onSave(next);
      setSaving(false);
      if (!saved) return;
    }
    close();
  };
  // Only the edit ends, not the page around it.
  useEscapeLayer(edit !== null, () => {
    if (!saving) close();
  });
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void settle();
    }
  };
  return (
    <div className="group -mx-3 flex gap-3 rounded-md px-3 py-1.5 transition-colors duration-quick focus-within:bg-elevated hover:bg-elevated">
      <span
        className="flex w-icon-md shrink-0 items-center justify-center"
        style={{ height: '1lh' }}
        aria-hidden="true"
      >
        {text ? (
          <span className="size-1 rounded-full bg-muted" />
        ) : (
          <Plus className="size-icon-md text-muted" />
        )}
      </span>
      {edit === null ? (
        <button
          ref={line}
          type="button"
          onClick={() => {
            setEdit({ from: text, text });
          }}
          className={
            text
              ? 'min-w-0 flex-1 cursor-text break-words text-left text-primary'
              : 'flex-1 cursor-text text-left text-muted'
          }
        >
          {text || 'Add a note'}
          {where && <span className="block text-caption text-muted">{where}</span>}
        </button>
      ) : (
        <div className="min-w-0 flex-1">
          <textarea
            ref={field}
            autoFocus
            value={edit.text}
            rows={1}
            maxLength={limit}
            readOnly={saving}
            aria-label="Note"
            onChange={(event) => {
              setEdit({ ...edit, text: event.target.value });
            }}
            onBlur={() => {
              if (!crossed) void settle();
            }}
            onKeyDown={onKeyDown}
            className="field-sizing-content block w-full resize-none bg-transparent text-primary focus-visible:outline-none"
          />
          {crossed && (
            <p role="status" className="mt-1 text-body text-secondary">
              {name} just changed this: “{text}”
              <br />
              Enter keeps yours, Escape keeps {name}’s.
            </p>
          )}
        </div>
      )}
      {onForget && (
        <span
          className="-my-0.5 flex opacity-0 transition-opacity duration-quick focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
          // Leaving a line you are writing in saves it, and two changes at once would collide.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
        >
          <Button
            variant="ghost"
            size="sm"
            icon={X}
            aria-label={`Forget: ${text}`}
            onClick={onForget}
          />
        </span>
      )}
    </div>
  );
}

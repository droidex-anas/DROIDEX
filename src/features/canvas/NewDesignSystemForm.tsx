// The New design system dialog's two forms: a DESIGN.md to write, paste or upload, or CSS
// variables or a Tailwind config to paste. The sidecar maps what it can onto
// the shared primitives and keeps the rest, so the form only collects text.

import { useId, useRef, useState } from 'react';
import { Upload } from '@droidex/icons';
import { Button } from '../../components/ui/Button';
import { DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { canvasMessage, CanvasRequestError } from './client';
import type { DesignSystemSource } from '@droidex/protocol';
import { MAX_KIT_NAME_LENGTH } from './designSystemDocumentValidation';

// The sidecar's own bound on kit guidance; a larger file cannot be a DESIGN.md.
const MAX_DESIGN_MD_BYTES = 16 * 1024;

const COPY = {
  designMd: {
    title: 'New from DESIGN.md',
    hint: 'Write, paste or upload a DESIGN.md. Its css blocks set the tokens, and the whole text guides the agent.',
    field: 'DESIGN.md',
    placeholder:
      '# Paper and ink\n\nQuiet warm surfaces, one confident accent.\n\n```css\n:root {\n  --background: #fbf8f3;\n  --primary: #8a5a1f;\n}\n.dark {\n  --background: #171513;\n}\n```',
  },
  cssOrTailwind: {
    title: 'New from CSS or Tailwind config',
    hint: 'Paste CSS variables from :root, @theme and light or dark rules, or a Tailwind config. Familiar names map onto the shared primitives; the rest are kept as unmapped.',
    field: 'CSS variables or Tailwind config',
    placeholder:
      ':root {\n  --background: #fbf8f3;\n  --foreground: #241f1a;\n  --primary: #8a5a1f;\n  --radius: 10px;\n}\n.dark {\n  --background: #171513;\n  --foreground: #efe9e1;\n}',
  },
} as const;

export function NewDesignSystemForm({
  kind,
  onCreate,
  onCancel,
}: {
  kind: DesignSystemSource['kind'];
  onCreate: (mutationId: string, name: string, source: DesignSystemSource) => Promise<void>;
  onCancel: () => void;
}) {
  const copy = COPY[kind];
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept until the sidecar answers, so resubmitting the same text after a lost
  // reply finds the kit that save made; an edit is a new kit.
  const mutationId = useRef(crypto.randomUUID());
  const edited = () => {
    mutationId.current = crypto.randomUUID();
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const textId = useId();
  const filled = name.trim() !== '' && text.trim() !== '';

  const submit = async () => {
    if (pending || !filled) return;
    setPending(true);
    setError(null);
    try {
      await onCreate(mutationId.current, name.trim(), { kind, text });
    } catch (failure) {
      // A refusal saved nothing, so the next attempt is a new kit.
      if (failure instanceof CanvasRequestError) mutationId.current = crypto.randomUUID();
      setError(canvasMessage(failure));
      setPending(false);
    }
  };

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_DESIGN_MD_BYTES) {
      setError('That file is larger than a DESIGN.md can be (16 KiB).');
      return;
    }
    try {
      setText(await file.text());
      edited();
      setError(null);
      if (name.trim() === '') setName(file.name.replace(/\.(?:md|markdown|txt)$/i, ''));
    } catch {
      setError('That file could not be read. Choose it again.');
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <DialogTitle>{copy.title}</DialogTitle>
      <p className="mt-1 text-body text-secondary">{copy.hint}</p>
      <DialogBody className="flex flex-1 flex-col gap-4">
        <Field label="Name">
          <Input
            value={name}
            maxLength={MAX_KIT_NAME_LENGTH}
            autoFocus
            placeholder="My design system"
            onChange={(event) => {
              setName(event.target.value);
              edited();
            }}
          />
        </Field>
        <div className="flex min-h-0 flex-1 flex-col gap-1.5">
          <label htmlFor={textId} className="select-none text-label text-secondary">
            {copy.field}
          </label>
          <textarea
            id={textId}
            value={text}
            spellCheck={false}
            placeholder={copy.placeholder}
            onChange={(event) => {
              setText(event.target.value);
              edited();
            }}
            className="min-h-0 flex-1 resize-none rounded-md bg-field px-3 py-2 text-body-lg text-primary transition-colors duration-150 ease-out placeholder:text-muted hover:bg-active"
          />
        </div>
        {error && (
          <p role="alert" className="text-body text-danger">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogActions>
        {kind === 'designMd' && (
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              className="hidden"
              onChange={(event) => {
                void upload(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
            <Button variant="ghost" icon={Upload} onClick={() => fileRef.current?.click()}>
              Upload .md
            </Button>
          </>
        )}
        <span className="flex-1" />
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" busy={pending} disabled={!filled}>
          {pending ? 'Creating…' : 'Create design system'}
        </Button>
      </DialogActions>
    </form>
  );
}

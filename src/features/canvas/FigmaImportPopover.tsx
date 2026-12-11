// Import from Figma: one small card for the whole flow, opened from the
// board's toolbar, the empty canvas, or a frame link pasted on the board. With no
// token saved it asks for one right there; then it takes the frame link, shows
// the import running, and says plainly what to change when Figma or the link
// says no. The frame lands on the board, focused, and the card closes. Closed
// early, the import still finishes and reports in a toast.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Lock, Spinner } from '@droidex/icons';
import { FigmaLogo } from '../../components/FigmaLogo';
import { FigmaTokenGuideButton } from '../../components/FigmaTokenSetting';
import { useFigmaToken } from '../../hooks/useFigmaToken';
import { Button } from '../../components/ui/Button';
import { Field, Input } from '../../components/ui/Field';
import { Popover } from '../../components/ui/Popover';
import type { AnchorPoint } from '../../components/ui/usePopoverPosition';
import { PRIMARY_MODIFIER_LABEL } from '../../lib/shortcuts';
import { dismissToast, pushToast, toast } from '../../lib/toast';
import {
  errorCode,
  failureMessage,
  figmaLinkProblem,
  placeFigmaFrame,
  type PasteBoard,
} from './useBoardPaste';

type Step = 'connect' | 'link';

const TOKEN_STEPS = [
  'In Figma, open Settings › Security.',
  'Generate a personal access token with read access to file content.',
  'Paste it below.',
];
const PASTE_KEYS = PRIMARY_MODIFIER_LABEL === '⌘' ? '⌘V' : 'Ctrl+V';
type Phase = 'idle' | 'connecting' | 'importing';

// Imports whose card closed early share one progress toast, which goes when the last ends.
let backgroundImports = 0;
let backgroundToast = 0;

function sendToBackground() {
  if (backgroundImports === 0) backgroundToast = pushToast('Importing from Figma…', 'info', 0);
  backgroundImports += 1;
}

function endInBackground() {
  backgroundImports -= 1;
  if (backgroundImports === 0) dismissToast(backgroundToast);
}

/** Whether this computer has the family: a sample set in it measures unlike both generic fonts. */
function installedFont(family: string): boolean {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return false;
  const width = (font: string) => {
    context.font = `40px ${font}`;
    return context.measureText('mmmmmmmmmmlli10WQ').width;
  };
  return ['monospace', 'serif'].some(
    (generic) => width(`"${family}", ${generic}`) !== width(generic),
  );
}

export interface FigmaImportRequest {
  /** A link pasted on the board, imported as soon as Figma is connected; empty otherwise. */
  link: string;
  /** What the card hangs from, and hands focus back to. */
  anchor: HTMLElement | null;
  /** Where to open when there is no anchor to hang from. */
  point?: AnchorPoint;
}

export function FigmaImportPopover({
  request,
  board,
  onClose,
}: {
  request: FigmaImportRequest;
  /** The board the frame lands on, as it is when the import starts. */
  board: () => PasteBoard;
  onClose: () => void;
}) {
  const token = useFigmaToken();
  const [step, setStep] = useState<Step | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [link, setLink] = useState(request.link);
  const [draft, setDraft] = useState('');
  const [linkError, setLinkError] = useState<string | undefined>();
  const [tokenError, setTokenError] = useState<string | undefined>();
  const [failure, setFailure] = useState('');
  const anchorRef = useRef(request.anchor);
  const shown = useRef(true);
  const running = useRef(false);
  // Only a pasted link imports on its own, and only until the user takes over.
  const autoImport = useRef(request.link !== '');
  const linkRef = useRef<HTMLInputElement>(null);
  const tokenRef = useRef<HTMLInputElement>(null);

  // Set again on mount, as StrictMode replays this effect on a card that stays.
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      if (running.current) sendToBackground();
    };
  }, []);

  const runImport = async (target: string) => {
    const problem = figmaLinkProblem(target);
    setFailure('');
    setLinkError(problem ?? undefined);
    autoImport.current = false;
    if (problem) {
      linkRef.current?.focus();
      return;
    }
    setPhase('importing');
    running.current = true;
    try {
      const placed = await placeFigmaFrame(target.trim(), board());
      running.current = false;
      if (!shown.current) endInBackground();
      if (placed) {
        toast.success(`Imported “${placed.frame.name}” from Figma.`);
        const missing = placed.missingFonts.filter((family) => !installedFont(family));
        if (missing.length > 0)
          toast.info(
            `Couldn’t get these fonts from Google Fonts or this computer, so they’re set in a fallback font: ${missing.join(', ')}.`,
          );
      }
      if (shown.current) onClose();
    } catch (error) {
      running.current = false;
      if (!shown.current) {
        endInBackground();
        toast.error(`Couldn’t import from Figma. ${failureMessage(error)}`);
        return;
      }
      setPhase('idle');
      const code = errorCode(error);
      if (code === 'missing_token' || code === 'unauthorized') {
        // The link the user asked for imports once they connect again.
        autoImport.current = true;
        setTokenError(
          code === 'unauthorized'
            ? 'Figma didn’t accept the saved token. Paste a new one with read access to file content.'
            : undefined,
        );
        setStep('connect');
      } else if (code === 'invalid_input') {
        setLinkError(failureMessage(error));
        linkRef.current?.focus();
      } else setFailure(failureMessage(error));
    }
  };

  // The first step waits on main's answer about the token; a pasted link
  // starts importing straight away when Figma is already connected.
  const started = useRef(false);
  useEffect(() => {
    if (token.saved === null || started.current) return;
    started.current = true;
    setStep(token.saved ? 'link' : 'connect');
    if (token.saved && request.link !== '') void runImport(request.link);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, on main's first answer
  }, [token.saved]);

  useEffect(() => {
    if (step === 'connect') tokenRef.current?.focus();
    else if (step === 'link' && phase === 'idle') linkRef.current?.focus();
  }, [step, phase]);

  const connect = async () => {
    if (draft.trim() === '') return;
    setPhase('connecting');
    const saved = await token.save(draft);
    if (!shown.current) return;
    setPhase('idle');
    if (!saved) return;
    setDraft('');
    setTokenError(undefined);
    setStep('link');
    // A pasted link that brought the user here imports once Figma is connected.
    if (autoImport.current) void runImport(link);
  };

  const importing = phase === 'importing';
  const busy = phase !== 'idle';
  // The toolbar's tool opens it above the toolbar; the empty canvas's card, or a point, beside it.
  const aboveToolbar = request.anchor !== null && request.anchor.dataset.figmaImport === undefined;

  return (
    <Popover
      open
      onClose={onClose}
      anchorRef={anchorRef}
      anchorPoint={request.anchor ? undefined : request.point}
      label={step === 'connect' ? 'Connect Figma' : 'Import from Figma'}
      placement={aboveToolbar ? 'top' : 'right-start'}
      width={360}
      // Clear of the bar or card it hangs from, rather than the primitive's 4px.
      className={aboveToolbar ? '-mt-2 rounded-xl' : 'ml-2.5 rounded-xl'}
    >
      <header className="flex items-center gap-3 px-5 pb-4 pt-5">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-text/5">
          <FigmaLogo size={20} />
        </span>
        <div className="flex min-w-0 flex-col">
          <h2 className="text-body-strong text-primary">
            {step === 'connect' ? 'Connect Figma' : 'Import from Figma'}
          </h2>
          <p className="text-caption text-muted">
            {step === 'connect'
              ? 'One token, and every canvas can import frames.'
              : 'Layers, auto layout and text, ready to edit.'}
          </p>
        </div>
      </header>

      {step === null && (
        <p
          role="status"
          className="flex items-center gap-2 px-5 pb-5 text-label font-normal text-muted"
        >
          <Spinner className="size-icon-sm animate-spin" aria-hidden />
          Checking your Figma connection…
        </p>
      )}

      {step === 'connect' && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          <div className="flex flex-col gap-4 px-5">
            <ol className="flex flex-col gap-2 rounded-lg bg-text/[0.04] p-3">
              {TOKEN_STEPS.map((text, index) => (
                <li
                  key={text}
                  className="flex items-start gap-2.5 text-label font-normal text-secondary"
                >
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-text/10 text-caption tabular-nums text-primary">
                    {index + 1}
                  </span>
                  <span className="pt-0.5">{text}</span>
                </li>
              ))}
            </ol>
            <Field label="Personal access token" error={tokenError}>
              <Input
                ref={tokenRef}
                variant="compact"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="figd_…"
                value={draft}
                disabled={busy}
                leading={<Lock className="mr-1.5 size-icon-sm" />}
                onChange={(event) => {
                  setDraft(event.target.value);
                }}
              />
            </Field>
            <p className="text-caption text-muted">
              Encrypted with your system keychain and kept on this computer through restarts and
              updates. DROIDEX only reads files.
            </p>
          </div>
          <Footer>
            <FigmaTokenGuideButton />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={phase === 'connecting'}
              disabled={draft.trim() === '' || busy}
            >
              Connect
            </Button>
          </Footer>
        </form>
      )}

      {step === 'link' && (
        <form
          aria-busy={importing}
          onSubmit={(event) => {
            event.preventDefault();
            void runImport(link);
          }}
        >
          <div className="flex flex-col gap-4 px-5">
            <Field
              label="Frame link"
              error={linkError}
              hint="In Figma, right-click a frame and choose Copy link to selection."
            >
              <Input
                ref={linkRef}
                variant="compact"
                leading={<Link className="mr-1.5 size-icon-sm" />}
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="figma.com/design/…?node-id=…"
                value={link}
                disabled={importing}
                onChange={(event) => {
                  setLink(event.target.value);
                  setLinkError(undefined);
                  setFailure('');
                }}
              />
            </Field>
            <LinkStatus importing={importing} failure={failure} />
          </div>
          <Footer>
            <span className="flex items-center gap-1">
              <span className="flex items-center gap-1.5 pl-1 text-caption text-muted">
                <span aria-hidden className="size-1.5 rounded-full bg-success" />
                Connected
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={importing}
                onClick={() => {
                  setTokenError(undefined);
                  setStep('connect');
                }}
              >
                Change token
              </Button>
            </span>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              loading={importing}
              disabled={link.trim() === '' || importing}
            >
              Import
            </Button>
          </Footer>
        </form>
      )}
    </Popover>
  );
}

function LinkStatus({ importing, failure }: { importing: boolean; failure: string }) {
  if (importing)
    return (
      <p role="status" className="flex items-center gap-2 text-label font-normal text-secondary">
        <Spinner className="size-icon-sm shrink-0 animate-spin" aria-hidden />
        Reading the frame from Figma…
      </p>
    );
  if (failure !== '')
    return (
      <p role="alert" className="text-label font-normal text-danger">
        {failure}
      </p>
    );
  return (
    <p className="text-caption text-muted">
      Tip: paste a frame link straight onto the canvas with {PASTE_KEYS}.
    </p>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return (
    <div className="mt-5 flex items-center justify-between gap-2 bg-text/[0.03] px-4 py-3">
      {children}
    </div>
  );
}

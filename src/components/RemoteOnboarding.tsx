import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Laptop, Lock, ShieldCheck, type IconComponent } from '@droidex/icons';
import { HANDLE_PATTERN } from '../../packages/remote/src';
import type { RemoteProfile, RemoteState } from '../../packages/remote/src/desktop';
import { remoteClientHost } from '../features/remote/remoteAddress';
import {
  AuthenticatorPreview,
  IdentityPreview,
  PhonePreview,
} from '../features/remote/RemoteSetupPreview';
import type { RunRemote } from '../features/remote/useRemoteAccess';
import { useRemoteSetup, type RemoteSetupStep } from '../features/remote/useRemoteSetup';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { EASE_SMOOTH_OUT, TRANSITION } from '../lib/motion';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { cn } from './ui/cn';
import { CodeField } from './ui/CodeField';
import { Field, Input } from './ui/Field';

const STEPS: Record<RemoteSetupStep, { title: string; line: string }> = {
  1: {
    title: 'Claim your username',
    line: 'Your Remote address and your avatar are made from it.',
  },
  2: {
    title: 'Link your authenticator',
    line: 'Add an account in your authenticator app and scan the code, then enter its 6 digits.',
  },
  3: { title: 'Go live', line: 'You can turn Remote off at any time.' },
};

// The preview sits beside the form once the settings area is 720 wide, which
// leaves the card this much after the page's gutters.
const SPLIT_MIN_CARD_WIDTH = 656;

const HANDLE_RULE = '3–30 lowercase letters, numbers or hyphens';

const FORM_ENTER = { opacity: 1, y: 0, transition: { duration: 0.2, ease: EASE_SMOOTH_OUT } };
const PREVIEW_ENTER = { opacity: 1, transition: { duration: 0.2, ease: EASE_SMOOTH_OUT } };
const LEAVE = { opacity: 0, transition: TRANSITION.close };

// One line of help that swaps its text with a cross-fade. An empty line keeps
// its height, so what sits under it never moves.
function HelpLine({ text, danger = false }: { text: string; danger?: boolean }) {
  return (
    <span aria-live="polite" className="grid">
      <AnimatePresence initial={false}>
        <motion.span
          key={text}
          className={cn('col-start-1 row-start-1', danger && 'text-danger')}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={TRANSITION.quick}
        >
          {text || '\u00a0'}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

function IdentityFields({
  draft,
  host,
  busy,
  failure,
  onDraft,
}: {
  draft: RemoteProfile;
  host: string;
  busy: boolean;
  /** Why the last claim did not land, in the laptop's words. */
  failure: string;
  onDraft: (draft: RemoteProfile) => void;
}) {
  const nameRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
  }, []);
  // The fields are disabled while the claim runs, so a refusal hands the
  // username back selected, ready to be typed over.
  useEffect(() => {
    if (busy || !failure) return;
    usernameRef.current?.focus();
    usernameRef.current?.select();
  }, [busy, failure]);

  return (
    <div className="flex flex-col gap-4">
      <Field label="Name" hint="Shown when a device asks to pair">
        <Input
          ref={nameRef}
          value={draft.displayName}
          disabled={busy}
          maxLength={80}
          placeholder="Ada Lovelace"
          autoComplete="name"
          onChange={(event) => {
            onDraft({ ...draft, displayName: event.target.value });
          }}
        />
      </Field>
      <Field
        label="Username"
        hint={<HelpLine text={failure || HANDLE_RULE} danger={failure !== ''} />}
      >
        <Input
          ref={usernameRef}
          leading={<span className="block max-w-40 truncate">{host}/</span>}
          value={draft.username}
          disabled={busy}
          maxLength={30}
          placeholder="ada"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(event) => {
            onDraft({ ...draft, username: event.target.value.toLowerCase() });
          }}
        />
      </Field>
    </div>
  );
}

const FACTS: { icon: IconComponent; text: string }[] = [
  { icon: Lock, text: 'End-to-end encrypted; the relay never sees your chats' },
  { icon: ShieldCheck, text: 'New devices need this laptop’s approval' },
  { icon: Laptop, text: 'Your laptop must stay on and awake' },
];

function GoLiveFacts({ error }: { error: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <ul className="flex flex-col gap-3">
        {FACTS.map((fact) => (
          <li key={fact.text} className="flex items-start gap-3 text-body text-secondary">
            <fact.icon className="mt-px size-icon-md shrink-0 text-muted" aria-hidden="true" />
            {fact.text}
          </li>
        ))}
      </ul>
      <p className="text-caption text-muted">
        <HelpLine text={error} danger />
      </p>
    </div>
  );
}

// Whether the preview fits beside the form. A phone always stacks it above.
function useSplit() {
  const { phone } = useViewportLayout();
  const sectionRef = useRef<HTMLElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    setWidth(section.offsetWidth);
    const observer = new ResizeObserver(() => {
      setWidth(section.offsetWidth);
    });
    observer.observe(section);
    return () => {
      observer.disconnect();
    };
  }, []);
  return { sectionRef, split: !phone && (width === null || width >= SPLIT_MIN_CARD_WIDTH) };
}

// The one-time setup journey: username, authenticator, turn on. It is one
// card of one size whose form and preview change, with the step above and
// the action row below staying where they are.
export function RemoteOnboarding({
  state,
  busy,
  error,
  run,
  setError,
  onTurnOn,
}: {
  state: RemoteState;
  busy: boolean;
  error: string;
  run: RunRemote;
  setError: (message: string) => void;
  /** Remote is being switched on from the last step. */
  onTurnOn: () => void;
}) {
  const formId = useId();
  const { sectionRef, split } = useSplit();
  const { step, secret, retrySecret, editIdentity, identitySaved } = useRemoteSetup(state);
  const [draft, setDraft] = useState(state.profile);
  const [code, setCode] = useState('');
  const [codeRejected, setCodeRejected] = useState(false);
  const [pasteHint, setPasteHint] = useState('');
  const host = remoteClientHost(state);
  const usernameValid = HANDLE_PATTERN.test(draft.username);

  const claim = async () => {
    const api = window.droidex;
    if (!api) return;
    const profile = { displayName: draft.displayName.trim(), username: draft.username };
    if (await run(() => api.configureRemote({ profile }))) identitySaved();
  };

  const verify = async (entered: string) => {
    const api = window.droidex;
    if (!api || busy || secret.status !== 'ready' || !/^\d{6}$/.test(entered)) return;
    if (await run(() => api.confirmRemoteAuthenticator(entered))) return;
    setCode('');
    setCodeRejected(true);
  };

  const turnOn = () => {
    const api = window.droidex;
    if (!api) return;
    onTurnOn();
    void run(() => api.configureRemote({ enabled: true }));
  };

  let form: ReactNode;
  let preview: ReactNode;
  let primary: { label: string; ready: boolean; submit: () => void };
  if (step === 1) {
    form = (
      <IdentityFields
        draft={draft}
        host={host}
        busy={busy}
        failure={error}
        onDraft={(next) => {
          setDraft(next);
          if (error) setError('');
        }}
      />
    );
    preview = <IdentityPreview profile={draft} host={host} />;
    primary = {
      label: usernameValid ? `Claim @${draft.username}` : 'Claim username',
      ready: usernameValid && draft.displayName.trim() !== '',
      submit: () => void claim(),
    };
  } else if (step === 2) {
    const problem = codeRejected ? 'That code didn’t match. Try the next one.' : error;
    form = (
      <div className="flex flex-col gap-1.5">
        <CodeField
          value={code}
          onChange={(value) => {
            setCode(value);
            setCodeRejected(false);
            setPasteHint('');
            if (error) setError('');
          }}
          onComplete={(entered) => void verify(entered)}
          onPasteProblem={setPasteHint}
          busy={busy}
          invalid={codeRejected}
        />
        <p className="text-caption text-muted">
          <HelpLine text={problem || pasteHint} danger={problem !== ''} />
        </p>
      </div>
    );
    preview = (
      <AuthenticatorPreview
        secret={secret}
        stacked={!split}
        onRetry={retrySecret}
        onError={setError}
      />
    );
    primary = {
      label: 'Verify',
      ready: secret.status === 'ready' && code.length === 6,
      submit: () => void verify(code),
    };
  } else {
    form = <GoLiveFacts error={error} />;
    preview = <PhonePreview />;
    primary = { label: 'Turn on Remote', ready: true, submit: turnOn };
  }
  const { title, line } = STEPS[step];

  return (
    <section ref={sectionRef}>
      <Card className={cn('flex', split ? 'h-remote-setup flex-row' : 'flex-col-reverse')}>
        <div
          className={cn(
            'flex min-w-0 flex-1 flex-col p-6 phone:p-4',
            !split && 'min-h-remote-setup',
          )}
        >
          <p className="text-caption tabular-nums text-muted">Step {step} of 3</p>
          <form
            id={formId}
            className="relative mt-1 flex-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (primary.ready && !busy) primary.submit();
            }}
          >
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div
                key={step}
                initial={{ opacity: 0, y: 8 }}
                animate={FORM_ENTER}
                exit={LEAVE}
              >
                <h3 className="text-heading text-primary">{title}</h3>
                <p className="mt-1 text-body text-muted">{line}</p>
                <div className="mt-6">{form}</div>
              </motion.div>
            </AnimatePresence>
          </form>
          <div className="flex items-center justify-between pt-4">
            <Button
              variant="ghost"
              disabled={busy}
              className={cn('touch-target -ml-3', step !== 2 && 'invisible')}
              onClick={() => {
                setError('');
                setCode('');
                setCodeRejected(false);
                editIdentity();
              }}
            >
              Back
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              data-primary
              loading={busy}
              disabled={busy || !primary.ready}
            >
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={step}
                  className="block"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={TRANSITION.quick}
                >
                  {primary.label}
                </motion.span>
              </AnimatePresence>
            </Button>
          </div>
        </div>
        <div
          className={cn(
            'relative flex flex-col overflow-hidden bg-elevated',
            split ? 'w-60 shrink-0' : 'h-44',
          )}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={step}
              className="flex min-h-0 flex-1 flex-col"
              initial={{ opacity: 0 }}
              animate={PREVIEW_ENTER}
              exit={LEAVE}
            >
              {preview}
            </motion.div>
          </AnimatePresence>
        </div>
      </Card>
    </section>
  );
}

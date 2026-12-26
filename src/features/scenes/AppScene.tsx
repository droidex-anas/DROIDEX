import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUp,
  Check,
  FileText,
  Pencil,
  Plus,
  Spinner,
  SquarePen,
  Terminal,
} from '@droidex/icons';
import type { ProviderKind } from '@droidex/protocol';
import { ModelIcon } from '../../components/ModelIcon';
import { BrandMark } from '../../components/BrandMark';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Film } from '../../components/ui/Film';
import { Row } from '../../components/ui/Row';
import { SPRING, TRANSITION } from '../../lib/motion';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { SceneMenuBar, SceneScale, SceneWindow } from './Devices';

type Beat = 'write' | 'sent' | 'read' | 'edit' | 'test' | 'answer' | 'other';

const BEATS = [
  ['write', 2_000],
  ['sent', 1_100],
  ['read', 1_000],
  ['edit', 1_100],
  ['test', 1_500],
  ['answer', 2_800],
  ['other', 3_600],
] as const;
const ORDER = BEATS.map(([beat]) => beat);

const SCENE = { width: 640, height: 600 };
const WINDOW = { left: 56, top: 72, width: 720, height: 660 };
/** What the window's bleed leaves to draw in, sidebar aside. */
const PANE = { width: 384 };
const COMPOSER_TOP = 393;

const PROMPT = 'The CSV export drops the last row. Find out why and fix it.';
const TOOLS = [
  { from: 'read', icon: FileText, label: 'Read export.ts' },
  { from: 'edit', icon: Pencil, label: 'Edited export.ts' },
  { from: 'test', icon: Terminal, label: 'Ran the export tests' },
] as const;

const CHATS: readonly { agent: ProviderKind; title: string; until: Beat | null }[] = [
  { agent: 'claude', title: 'Fix CSV export', until: 'answer' },
  { agent: 'codex', title: 'Retry uploads', until: 'other' },
  { agent: 'droid', title: 'Plan billing', until: null },
  { agent: 'opencode', title: 'Tidy the tests', until: null },
];

const noop = () => undefined;
const APPEAR = {
  initial: { opacity: 0, y: 6 },
  animate: { opacity: 1, y: 0 },
  transition: TRANSITION.move,
};

/** One chat start to finish, while an agent in another one gets done too. */
export function AppFilm() {
  return (
    <Film<Beat> beats={BEATS} still="other">
      {(beat) => {
        const reached = (at: Beat) => ORDER.indexOf(beat) >= ORDER.indexOf(at);
        return (
          <AppWindow
            heading="Chats"
            title={beat === 'write' ? undefined : CHATS[0].title}
            sidebar={CHATS.map(({ agent, title, until }, index) => {
              const waits = index === 0 && beat === 'write';
              return (
                <Row
                  key={title}
                  icon={<ModelIcon provider={PROVIDER_MARKS[agent]} size={14} />}
                  label={title}
                  labelClassName={index === 0 ? undefined : 'text-secondary'}
                  active={index === 0}
                  onClick={noop}
                  trailing={
                    <ChatState
                      running={!waits && until !== null && !reached(until)}
                      done={until !== null && reached(until)}
                    />
                  }
                />
              );
            })}
          >
            <div className="flex flex-col items-start gap-4 text-prose text-primary">
              {reached('sent') && (
                <motion.p
                  initial={{ opacity: 0, y: 160, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={SPRING.panel}
                  className="ml-12 rounded-lg bg-prompt-bubble px-4 py-3"
                >
                  {PROMPT}
                </motion.p>
              )}
              <div className="flex flex-col gap-2 text-body text-secondary">
                {TOOLS.map(
                  ({ from, icon: Icon, label }) =>
                    reached(from) && (
                      <motion.p key={from} {...APPEAR} className="flex items-center gap-2">
                        <Icon className="size-icon-md text-muted" aria-hidden="true" />
                        {label}
                      </motion.p>
                    ),
                )}
                {reached('sent') && !reached('answer') && (
                  <motion.p {...APPEAR}>
                    <span className="shimmer-text">Working</span>
                  </motion.p>
                )}
              </div>
              {reached('answer') && (
                <motion.p {...APPEAR}>
                  The writer stopped one row early. It now writes every row, and a new test covers a
                  file with just one.
                </motion.p>
              )}
            </div>
            <SceneComposer agent="claude" text={beat === 'write' ? PROMPT : ''} />
          </AppWindow>
        );
      }}
    </Film>
  );
}

function ChatState({ running, done }: { running: boolean; done: boolean }) {
  if (running)
    return <Spinner className="size-icon-sm animate-spin text-muted" aria-hidden="true" />;
  if (!done) return null;
  return (
    <motion.span
      initial={{ opacity: 0, scale: 0.6 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={SPRING.press}
    >
      <Check className="size-icon-sm text-success" aria-hidden="true" />
    </motion.span>
  );
}

/** A new chat with the agents chosen so far, and the one it would start on. */
export function NewChatScene({
  agents,
  current,
}: {
  agents: readonly ProviderKind[];
  /** The agent in focus: pointed at, being set up, or starting new chats. */
  current: ProviderKind;
}) {
  return (
    <div inert aria-hidden="true" className="absolute inset-0">
      <AppWindow
        heading="Agents"
        sidebar={
          <AnimatePresence initial={false}>
            {agents.map((agent) => (
              <motion.div
                key={agent}
                layout="position"
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, transition: TRANSITION.quick }}
                transition={TRANSITION.move}
              >
                <Row
                  icon={<ModelIcon provider={PROVIDER_MARKS[agent]} size={14} />}
                  label={PROVIDER_LABELS[agent]}
                  labelClassName={agent === current ? undefined : 'text-secondary'}
                  active={agent === current}
                  onClick={noop}
                />
              </motion.div>
            ))}
          </AnimatePresence>
        }
      >
        <div className="flex flex-col items-center gap-6 pt-40 text-center">
          <span className="grid size-16 place-items-center text-primary">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={current}
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                transition={TRANSITION.move}
                className="col-start-1 row-start-1"
              >
                <ModelIcon provider={PROVIDER_MARKS[current]} size={56} />
              </motion.span>
            </AnimatePresence>
          </span>
          <p className="text-heading text-primary">What do you want to build today?</p>
        </div>
        <SceneComposer agent={current} text="" />
      </AppWindow>
    </div>
  );
}

function AppWindow({
  heading,
  title,
  sidebar,
  children,
}: {
  heading: string;
  /** The open chat's name, once it has one. */
  title?: string;
  sidebar: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <SceneMenuBar />
      <SceneScale {...SCENE} max={2}>
        <SceneWindow
          className="absolute"
          style={WINDOW}
          title={title}
          sidebar={
            <>
              <BrandMark size={12} className="mx-3 mb-4 text-primary" />
              <Row icon={<SquarePen />} label="New chat" onClick={noop} />
              <p className="px-3 pb-1 pt-4 text-label text-muted">{heading}</p>
              {sidebar}
            </>
          }
        >
          <div className="relative h-full px-6 pt-1" style={PANE}>
            {children}
          </div>
        </SceneWindow>
      </SceneScale>
    </>
  );
}

function SceneComposer({ agent, text }: { agent: ProviderKind; text: string }) {
  return (
    <div
      className="absolute inset-x-6 flex flex-col gap-3 rounded-lg bg-elevated p-3"
      style={{ top: COMPOSER_TOP }}
    >
      <p
        className={cn('min-h-control-touch px-1 text-prose', text ? 'text-primary' : 'text-muted')}
      >
        {text ? <Typed text={text} /> : 'What would you like to work on?'}
      </p>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" icon={Plus} aria-label="Add" />
        <span className="ml-auto flex items-center gap-2 text-body text-secondary">
          <ModelIcon provider={PROVIDER_MARKS[agent]} size={14} />
          {PROVIDER_LABELS[agent]}
        </span>
        <Button size="sm" shape="round" variant="primary" icon={ArrowUp} aria-label="Send" />
      </div>
    </div>
  );
}

/** Every word holds its place from the start, so a line never breaks twice. */
function Typed({ text }: { text: string }) {
  return text.split(' ').map((word, index) => (
    <motion.span
      key={index}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.12, delay: 0.3 + index * 0.09 }}
    >
      {word}{' '}
    </motion.span>
  ));
}

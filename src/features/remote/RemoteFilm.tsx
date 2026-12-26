import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowUp, Phone, Spinner } from '@droidex/icons';
import { BrandMark } from '../../components/BrandMark';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Film } from '../../components/ui/Film';
import { SPRING, TRANSITION } from '../../lib/motion';
import { SceneKeyboard, ScenePhone, SceneScale, SceneWindow } from '../scenes/Devices';

type Beat = 'scan' | 'code' | 'allow' | 'pressed' | 'open' | 'ask' | 'done';

const BEATS = [
  ['scan', 2_400],
  ['code', 2_300],
  ['allow', 1_500],
  ['pressed', 500],
  ['open', 1_500],
  ['ask', 2_400],
  ['done', 3_800],
] as const;

/** An announcement crops the devices at its lower edge; a tall pane shows the whole phone. */
const SCENE = {
  wide: { width: 500, height: 312, composer: 208 },
  tall: { width: 500, height: 452, composer: 312 },
};
type Shape = keyof typeof SCENE;
const WINDOW = { left: 28, top: 28, width: 428, height: 340 };
const PHONE_WIDTH = 178;
const PHONE = { right: 24, top: 52 };
/** The part of the laptop's window the phone leaves in view. */
const IN_VIEW = { width: 272 };

const CODE = ['4', '1', '7', '0', '9', '2'];
/** When each digit is typed, in seconds into its beat. */
const typedAt = (index: number) => 0.6 + index * 0.2;
const EARLIER = 'The export writes every row again. All 42 tests pass.';
const REQUEST = 'Ship it.';
const ANSWER = 'Merged. The release is building.';

const SWAP = {
  initial: { opacity: 0, y: 8 },
  animate: { opacity: 1, y: 0, transition: { ...TRANSITION.move, delay: 0.12 } },
  exit: { opacity: 0, transition: TRANSITION.quick },
};

/** Pairing a phone, start to finish, and then a request that both screens show. */
export function RemoteFilm({ shape = 'wide' }: { shape?: Shape }) {
  const { width, height } = SCENE[shape];
  return (
    <Film<Beat> beats={BEATS} still="done">
      {(beat) => (
        <SceneScale width={width} height={height} max={2}>
          <Scene beat={beat} composerTop={SCENE[shape].composer} />
        </SceneScale>
      )}
    </Film>
  );
}

/** The phone on its own, once the request is answered. */
export function RemotePhone({ className }: { className?: string }) {
  return (
    <ScenePhone width={PHONE_WIDTH} className={className}>
      <PhoneChat beat="done" composerTop={SCENE.tall.composer} />
    </ScenePhone>
  );
}

function Scene({ beat, composerTop }: { beat: Beat; composerTop: number }) {
  const paired = beat === 'open' || beat === 'ask' || beat === 'done';
  const deciding = beat === 'allow' || beat === 'pressed';
  let laptop: { key: string; view: ReactNode } = { key: 'pair', view: <PairCard /> };
  if (deciding) laptop = { key: 'allow', view: <AllowCard pressed={beat === 'pressed'} /> };
  if (paired) laptop = { key: 'chat', view: <Conversation beat={beat} /> };

  let phone: { key: string; view: ReactNode } = { key: 'scan', view: <Camera /> };
  if (beat === 'code') phone = { key: 'code', view: <CodeScreen /> };
  if (deciding) phone = { key: 'wait', view: <WaitScreen /> };
  if (paired) phone = { key: 'chat', view: <PhoneChat beat={beat} composerTop={composerTop} /> };

  return (
    <>
      <SceneWindow className="absolute" style={WINDOW}>
        <div className="absolute inset-y-0 left-0" style={IN_VIEW}>
          <AnimatePresence initial={false}>
            <motion.div key={laptop.key} {...SWAP} className="absolute inset-0 px-6 pt-2">
              {laptop.view}
            </motion.div>
          </AnimatePresence>
        </div>
      </SceneWindow>
      <ScenePhone width={PHONE_WIDTH} className="absolute" style={PHONE}>
        <AnimatePresence initial={false}>
          <motion.div key={phone.key} {...SWAP} className="absolute inset-0">
            {phone.view}
          </motion.div>
        </AnimatePresence>
      </ScenePhone>
    </>
  );
}

const QR_CELLS = 21;

function isDark(x: number, y: number): boolean {
  const far = QR_CELLS - 7;
  for (const [left, top] of [
    [0, 0],
    [far, 0],
    [0, far],
  ]) {
    const dx = x - left;
    const dy = y - top;
    if (dx < -1 || dx > 7 || dy < -1 || dy > 7) continue;
    const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
    return ring === 3 || ring <= 1;
  }
  return ((x * 7 + y * 13 + ((x * y) % 5) * 3 + ((x ^ y) % 7)) % 11) % 2 === 0;
}

/** Looks like a pairing code and scans as nothing. */
const QR_PATH = Array.from({ length: QR_CELLS * QR_CELLS }, (_, index) => {
  const x = index % QR_CELLS;
  const y = Math.floor(index / QR_CELLS);
  return isDark(x, y) ? `M${String(x)} ${String(y)}h1v1h-1z` : '';
}).join('');

function PairingQr({ size }: { size: number }) {
  return (
    <span className="block rounded-lg bg-qr-tile p-2">
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${String(QR_CELLS)} ${String(QR_CELLS)}`}
        shapeRendering="crispEdges"
        className="fill-brand-ink"
      >
        <path d={QR_PATH} />
      </svg>
    </span>
  );
}

export function PairCard() {
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-heading text-primary">Pair a device</p>
      <PairingQr size={132} />
      <p className="text-caption text-muted">Point your phone’s camera at the code.</p>
    </div>
  );
}

function AllowCard({ pressed }: { pressed: boolean }) {
  return (
    <div className="mt-6 flex w-56 flex-col gap-1 rounded-lg bg-raised p-4 shadow-lg">
      <p className="text-body-strong text-primary">Allow this iPhone?</p>
      <p className="flex items-center gap-1 text-caption text-muted">
        <Phone className="size-icon-sm" aria-hidden="true" />
        Safari, trusted for 7 days
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <Button size="sm">Deny</Button>
        <motion.span
          animate={{ scale: pressed ? 0.94 : 1 }}
          transition={SPRING.press}
          className="block"
        >
          <Button size="sm" variant="primary">
            Allow
          </Button>
        </motion.span>
      </div>
    </div>
  );
}

export function Camera() {
  return (
    <div className="flex h-full flex-col items-center bg-brand-ink pt-16">
      <span className="relative grid place-items-center p-3">
        {[
          'left-0 top-0',
          'right-0 top-0 rotate-90',
          'bottom-0 right-0 rotate-180',
          'bottom-0 left-0 -rotate-90',
        ].map((corner) => (
          <svg
            key={corner}
            width="18"
            height="18"
            viewBox="0 0 18 18"
            fill="none"
            strokeWidth="2.5"
            strokeLinecap="round"
            className={cn('absolute stroke-presence-amber', corner)}
          >
            <path d="M2 14V7a5 5 0 0 1 5-5h7" />
          </svg>
        ))}
        <PairingQr size={74} />
      </span>
      <motion.span
        initial={{ opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ ...TRANSITION.move, delay: 0.9 }}
        className="mt-4 rounded-full bg-presence-amber px-3 py-1 text-caption text-brand-ink"
      >
        Open DROIDEX
      </motion.span>
    </div>
  );
}

function CodeScreen() {
  return (
    <div className="flex h-full flex-col items-center px-3 pt-12 text-center">
      <BrandMark size={9} className="text-primary" />
      <p className="mt-4 text-body-strong text-primary">Enter your code</p>
      <p className="mt-1 text-caption text-muted">From your authenticator</p>
      <div className="mt-4 flex gap-1">
        {CODE.map((digit, index) => (
          <span
            key={index}
            className="grid h-control-sm w-5 place-items-center rounded-md bg-field text-body-strong tabular-nums text-primary"
          >
            <motion.span
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...TRANSITION.quick, delay: typedAt(index) }}
            >
              {digit}
            </motion.span>
          </span>
        ))}
      </div>
      <SceneKeyboard presses={CODE.map((key, index) => ({ key, at: typedAt(index) }))} />
    </div>
  );
}

function WaitScreen() {
  return (
    <div className="flex h-full flex-col items-center px-3 pt-16 text-center">
      <BrandMark size={9} className="text-primary" />
      <Spinner className="mt-10 size-icon-md animate-spin text-muted" aria-hidden="true" />
      <p className="mt-3 text-body-strong text-primary">Almost there</p>
      <p className="mt-1 text-caption text-muted">Allow it on your laptop</p>
    </div>
  );
}

function Conversation({ beat, compact = false }: { beat: Beat; compact?: boolean }) {
  const text = compact ? 'text-caption' : 'text-body';
  return (
    <div className={cn('flex flex-col items-start gap-3 text-primary', text)}>
      <p>{EARLIER}</p>
      {beat !== 'open' && (
        <motion.p
          initial={{ opacity: 0, y: 24, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          // The phone sends it, so the laptop shows it a moment later.
          transition={{ ...SPRING.panel, delay: compact ? 0 : 0.35 }}
          className="self-end rounded-lg bg-prompt-bubble px-3 py-2"
        >
          {REQUEST}
        </motion.p>
      )}
      {beat === 'ask' && (
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ ...TRANSITION.move, delay: 0.8 }}
        >
          <span className="shimmer-text">Working</span>
        </motion.p>
      )}
      {beat === 'done' && (
        <motion.p
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ ...TRANSITION.move, delay: compact ? 0.1 : 0 }}
        >
          {ANSWER}
        </motion.p>
      )}
    </div>
  );
}

function PhoneChat({ beat, composerTop }: { beat: Beat; composerTop: number }) {
  return (
    <div className="h-full pt-8">
      <p className="text-center text-caption text-muted">Fix the CSV export</p>
      <div className="mt-3 px-3">
        <Conversation beat={beat} compact />
      </div>
      <div
        style={{ top: composerTop }}
        className="absolute inset-x-2 flex items-center justify-between rounded-lg bg-elevated py-1 pl-3 pr-1 text-caption"
      >
        <span className={beat === 'open' ? 'text-primary' : 'text-muted'}>
          {beat === 'open' ? REQUEST : 'Message'}
        </span>
        <Button size="sm" shape="round" variant="primary" icon={ArrowUp} aria-label="Send" />
      </div>
    </div>
  );
}

import { AnimatePresence, motion } from 'framer-motion';
import { Laptop, Phone } from '@droidex/icons';
import { BrandMark } from '../../components/BrandMark';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { SPRING, TRANSITION } from '../../lib/motion';
import { thisComputer } from '../../lib/thisComputer';
import { ScenePhone, SceneScale, SceneWindow } from '../scenes/Devices';
import { Camera, PairCard } from './RemoteFilm';

/** What the person has to do away from this screen, or that it is done. */
export type RemoteSceneKind = 'pair' | 'code' | 'allow' | 'wake';

const SCENE = { width: 500, height: 420 };
const CODE = '417 092';

/**
 * One picture of the other device, beside the words that send you to it: the
 * authenticator that has the code, or the laptop that has the question.
 */
export function RemoteScene({
  kind,
  handle,
  device,
}: {
  kind: RemoteSceneKind;
  handle: string;
  /** This browser, as the laptop will name it. */
  device: string;
}) {
  return (
    <div inert aria-hidden="true" className="absolute inset-0">
      <SceneScale width={SCENE.width} height={SCENE.height} max={1.6}>
        <AnimatePresence initial={false}>
          <motion.div
            key={kind}
            className="absolute inset-0"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0, transition: SPRING.panel }}
            exit={{ opacity: 0, transition: TRANSITION.quick }}
          >
            {kind === 'pair' && <PairScene />}
            {kind === 'code' && <Authenticator handle={handle} />}
            {kind === 'allow' && <AllowPrompt device={device} />}
            {kind === 'wake' && <RemoteSettings />}
          </motion.div>
        </AnimatePresence>
      </SceneScale>
    </div>
  );
}

function PairScene() {
  return (
    <>
      <SceneWindow className="absolute" style={{ inset: '28px 44px 52px 28px' }}>
        <div className="px-6 pt-2">
          <PairCard />
        </div>
      </SceneWindow>
      <ScenePhone width={178} className="absolute" style={{ right: 24, top: 36 }}>
        <Camera />
      </ScenePhone>
    </>
  );
}

function Authenticator({ handle }: { handle: string }) {
  return (
    <ScenePhone width={232} className="absolute" style={{ left: 134, top: 36 }}>
      <div className="flex flex-col items-center px-4 pt-20 text-center">
        <BrandMark size={16} className="text-primary" />
        {handle && <p className="mt-2 w-full truncate text-body text-muted">@{handle}</p>}
        <div className="mt-8 flex w-full items-center justify-between rounded-lg bg-elevated px-4 py-3">
          <span className="text-heading tabular-nums text-primary">{CODE}</span>
          <TimeLeft />
        </div>
      </div>
    </ScenePhone>
  );
}

function TimeLeft() {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" strokeWidth="2.5">
      <circle cx="10" cy="10" r="8" className="stroke-active" />
      <circle
        cx="10"
        cy="10"
        r="8"
        pathLength="100"
        strokeDasharray="68 100"
        strokeLinecap="round"
        transform="rotate(-90 10 10)"
        className="stroke-presence-amber"
      />
    </svg>
  );
}

function AllowPrompt({ device }: { device: string }) {
  const DeviceIcon = /iPhone|Android/.test(device) ? Phone : Laptop;
  return (
    <SceneWindow className="absolute" style={{ inset: 40 }}>
      <div className="grid h-full place-items-center pb-10">
        <div className="w-72 rounded-lg bg-raised p-4 shadow-lg">
          <p className="text-body-strong text-primary">Allow this device?</p>
          <p className="mt-3 flex items-center gap-2 text-body text-secondary">
            <DeviceIcon className="size-icon-md shrink-0 text-muted" aria-hidden="true" />
            <span className="truncate">{device}</span>
          </p>
          <div className="mt-6 flex justify-end gap-2">
            <Button size="sm">Deny</Button>
            <motion.span
              className="block"
              animate={{ scale: [1, 0.92, 1] }}
              transition={{ duration: 0.36, repeat: Infinity, repeatDelay: 2.4 }}
            >
              <Button size="sm" variant="primary">
                Allow
              </Button>
            </motion.span>
          </div>
        </div>
      </div>
    </SceneWindow>
  );
}

function RemoteSettings() {
  return (
    <SceneWindow className="absolute" style={{ inset: 40 }}>
      <div className="flex flex-col gap-6 px-8 pt-4">
        <p className="text-heading text-primary">Connections</p>
        {['Remote access', `Keep ${thisComputer()} awake`].map((label) => (
          <div key={label} className="flex items-center justify-between text-body text-primary">
            {label}
            <Switch label={label} checked onChange={() => undefined} />
          </div>
        ))}
      </div>
    </SceneWindow>
  );
}

import { motion, useReducedMotion, type TargetAndTransition, type Transition } from 'framer-motion';
import { Announcement } from '../../components/ui/Announcement';
import { Button } from '../../components/ui/Button';
import { useStoreDispatch } from '../../hooks/useStore';
import { Line, Solid } from './RemoteArt';
import {
  LAUNCH_BROWSER,
  LAUNCH_BROWSER_LINES,
  LAUNCH_HALO,
  LAUNCH_HEIGHT,
  LAUNCH_LAPTOP_BASE,
  LAUNCH_LAPTOP_LID,
  LAUNCH_LAPTOP_LINES,
  LAUNCH_LINK,
  LAUNCH_LOCK,
  LAUNCH_LOCK_LINES,
  LAUNCH_MIRROR_RULES,
  LAUNCH_WIDTH,
} from './remoteLaunchArtPaths';

const ENTRANCE_SECONDS = 3.8;

// One-shot entrance, as shares of ENTRANCE_SECONDS: a packet leaves the
// laptop, the lock settles as it passes, the packet reaches the browser and its
// screen fills in to mirror the laptop, then everything rests.
const AT_LOCK = 0.28;
const LOCKED = 0.37;
const ARRIVED = 0.65;

type Keyframes = { opacity: number[] } | { y: number[] };

function settledFrame(frames: Keyframes): TargetAndTransition {
  if ('opacity' in frames) return { opacity: frames.opacity[frames.opacity.length - 1] };
  return { y: frames.y[frames.y.length - 1] };
}

// Under reduced motion every part shows its settled frame immediately.
function useEntrance() {
  const reduceMotion = useReducedMotion();
  return (frames: Keyframes, times: number[]) => {
    if (reduceMotion) return { initial: false as const, animate: settledFrame(frames) };
    const transition: Transition = {
      duration: ENTRANCE_SECONDS,
      times,
      ease: 'easeInOut',
    };
    return { initial: false as const, animate: frames, transition };
  };
}

function LaunchArt() {
  const entrance = useEntrance();
  const reduceMotion = useReducedMotion();
  return (
    <svg
      viewBox={`0 0 ${String(LAUNCH_WIDTH)} ${String(LAUNCH_HEIGHT)}`}
      aria-hidden="true"
      fill="none"
      strokeWidth={0.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="block h-auto w-full overflow-visible"
    >
      {LAUNCH_HALO.map((d) => (
        <path key={d} d={d} className="translate-y-1 fill-text/10 dark:fill-bg/60" />
      ))}
      <Solid paths={LAUNCH_LAPTOP_BASE} />
      <Line d={LAUNCH_LAPTOP_LINES.keyboard} tone="faint" />
      <Line d={LAUNCH_LAPTOP_LINES.trackpad} tone="faint" />
      <Solid paths={LAUNCH_LAPTOP_LID} />
      <Line d={LAUNCH_LAPTOP_LINES.screen} tone="mid" />
      <Line d={LAUNCH_LAPTOP_LINES.rules} tone="mid" />

      <Solid paths={LAUNCH_BROWSER} />
      <Line d={LAUNCH_BROWSER_LINES.screen} tone="mid" />
      <Line d={LAUNCH_BROWSER_LINES.bar} tone="lo" />
      <Line d={LAUNCH_BROWSER_LINES.dots} tone="lo" />
      <Line d={LAUNCH_BROWSER_LINES.address} tone="lo" />
      {LAUNCH_MIRROR_RULES.map((d, index) => {
        const shown = ARRIVED + 0.04 + index * 0.05;
        return (
          <motion.g
            key={d}
            {...entrance({ opacity: [0, 0, 1] }, [0, shown - 0.025, Math.min(1, shown + 0.025)])}
          >
            <Line d={d} tone="mid" />
          </motion.g>
        );
      })}

      <g strokeDasharray="0.01 3" strokeWidth={1}>
        <Line d={LAUNCH_LINK} tone="lo" />
      </g>
      <motion.g {...entrance({ opacity: [0, 0, 1] }, [0, ARRIVED, ARRIVED + 0.07])}>
        <Line d={LAUNCH_LINK} tone="success" />
      </motion.g>

      <Solid paths={LAUNCH_LOCK} />
      <Line d={LAUNCH_LOCK_LINES.top} tone="faint" />
      <motion.g {...entrance({ y: [-2.5, -2.5, 0] }, [0, AT_LOCK, LOCKED])}>
        <Line d={LAUNCH_LOCK_LINES.shackle} tone="hi" />
      </motion.g>
      <Line d={LAUNCH_LOCK_LINES.keyhole} tone="mid" />
      <motion.g {...entrance({ opacity: [0, 0, 1] }, [0, AT_LOCK, LOCKED])}>
        <Line d={LAUNCH_LOCK_LINES.keyhole} tone="success" />
      </motion.g>

      {!reduceMotion && (
        <motion.path
          d={LAUNCH_LINK}
          className="stroke-success"
          strokeWidth={1.6}
          initial={{ pathLength: 0.08, pathOffset: 0, opacity: 0 }}
          animate={{
            pathOffset: [0, 0, 0.44, 0.44, 0.92, 0.92],
            opacity: [0, 1, 1, 1, 1, 0],
          }}
          transition={{
            duration: ENTRANCE_SECONDS,
            times: [0, 0.05, AT_LOCK, LOCKED, ARRIVED, ARRIVED + 0.05],
            ease: 'easeInOut',
          }}
        />
      )}
    </svg>
  );
}

export default function RemoteAnnouncement({ onClose }: { onClose: () => void }) {
  const dispatch = useStoreDispatch();
  return (
    <Announcement
      name="Remote"
      title="DROIDEX, from any browser"
      lead="Open this laptop’s chats from your phone or another computer, end-to-end encrypted."
      sky="teal"
      art={
        <div className="flex h-full items-center">
          <LaunchArt />
        </div>
      }
      action={
        <Button
          variant="primary"
          onClick={() => {
            onClose();
            dispatch({
              type: 'OPEN_SETTINGS',
              request: { tab: 'Remote', step: 'claim-username' },
            });
          }}
        >
          Claim your username
        </Button>
      }
      onClose={onClose}
    />
  );
}

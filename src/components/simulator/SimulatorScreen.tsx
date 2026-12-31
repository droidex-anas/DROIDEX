import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import type { SimulatorBody, SimulatorBox, SimulatorNote, SimulatorState } from '@droidex/protocol';
import { useDocumentVisible } from '../../hooks/useDocumentVisible';
import { useUserAway } from '../../hooks/useUserAway';
import { simulatorApi } from '../../lib/simulator';
import { playSimulator } from '../../lib/simulatorVideo';
import { cn } from '../ui/cn';
import { AgentNotes } from './AgentNotes';
import { useSimulatorBodies } from './useSimulatorBodies';

type Screen = NonNullable<SimulatorState['screen']>;
type Size = Pick<Screen, 'width' | 'height'>;

const isSideways = ({ turn }: Screen) => turn === 90 || turn === 270;

const sideways = ({ width, height }: Size): Size => ({ width: height, height: width });

/** The body around the screen that is on. Until a screen is known, it is the first. */
function bodyFor(bodies: SimulatorBody[], shown: Screen | undefined): SimulatorBody | undefined {
  const upright = shown && isSideways(shown) ? sideways(shown) : shown;
  return (
    bodies.find(
      ({ screen }) =>
        Math.round(screen.width) === upright?.width && Math.round(screen.height) === upright.height,
    ) ?? bodies.at(0)
  );
}

/** Where a box on an upright device goes when the device is turned clockwise. */
function turned(box: SimulatorBox, { width, height }: Size, turn: Screen['turn']): SimulatorBox {
  const right = width - box.x - box.width;
  const below = height - box.y - box.height;
  switch (turn) {
    case 0:
      return box;
    case 90:
      return { x: below, y: box.x, ...sideways(box) };
    case 180:
      return { ...box, x: right, y: below };
    case 270:
      return { x: box.y, y: right, ...sideways(box) };
  }
}

const percent = (part: number, whole: number) => `${String((part / whole) * 100)}%`;

const placeIn = ({ width, height }: Size, box: SimulatorBox): CSSProperties => ({
  left: percent(box.x, width),
  top: percent(box.y, height),
  width: percent(box.width, width),
  height: percent(box.height, height),
});

/**
 * A chat's simulator as the device it is, with its screen live, as large as its
 * container allows. `children` lie over the screen.
 */
export function SimulatorScreen({
  state,
  udid,
  canvasRef,
  onAnswer,
  children,
}: {
  state: SimulatorState;
  udid: string;
  /** The picture as it comes, upright whichever way the device is held. */
  canvasRef?: RefObject<HTMLCanvasElement | null>;
  /** The user has pressed one of the agent's notes. */
  onAnswer?: (note: SimulatorNote) => void;
  children?: ReactNode;
}) {
  const bodies = useSimulatorBodies(udid);
  // The device appears whole rather than growing its body a moment later.
  if (!bodies) return null;
  return (
    <Device state={state} canvasRef={canvasRef} body={bodyFor(bodies, state.screen)}>
      {children}
      <AgentNotes state={state} onAnswer={onAnswer} />
    </Device>
  );
}

/** Before the first picture says otherwise, a phone's usual shape. */
const USUAL_SCREEN: Size = { width: 402, height: 874 };

function Device({
  state: { appSessionId, phase, screen },
  body,
  canvasRef: givenRef,
  children,
}: {
  state: SimulatorState;
  body: SimulatorBody | undefined;
  canvasRef?: RefObject<HTMLCanvasElement | null>;
  children: ReactNode;
}) {
  const ownRef = useRef<HTMLCanvasElement>(null);
  const canvasRef = givenRef ?? ownRef;
  const [hasPicture, setHasPicture] = useState(false);
  const isVisible = useDocumentVisible();
  const isAway = useUserAway();
  const isOn = phase === 'live' || phase === 'connecting' || phase === 'reconnecting';

  useEffect(() => {
    const canvas = canvasRef.current;
    const api = simulatorApi();
    // A simulator that is being watched is never shut down.
    if (!canvas || !api || !isVisible || isAway || !isOn) return;
    return playSimulator(canvas, api.stream(appSessionId), () => {
      setHasPicture(true);
    });
  }, [appSessionId, canvasRef, isVisible, isAway, isOn]);
  // The last picture stays while nobody is watching, but not once the device is off.
  useEffect(() => {
    if (!isOn) setHasPicture(false);
  }, [isOn]);

  const turn = screen?.turn ?? 0;
  const bare = screen && isSideways(screen) ? sideways(screen) : (screen ?? USUAL_SCREEN);
  const upright = body ?? bare;
  const glass: SimulatorBody['screen'] = body?.screen ?? { x: 0, y: 0, ...bare };
  const shown = screen && isSideways(screen) ? sideways(upright) : upright;
  return (
    <div className="grid h-full w-full place-items-center [container-type:size]">
      <div
        className="relative"
        style={{
          aspectRatio: `${String(shown.width)} / ${String(shown.height)}`,
          width: `min(100cqw, calc(100cqh * ${String(shown.width / shown.height)}))`,
        }}
      >
        <div
          className="absolute"
          style={{
            ...placeIn(shown, {
              x: (shown.width - upright.width) / 2,
              y: (shown.height - upright.height) / 2,
              width: upright.width,
              height: upright.height,
            }),
            transform: `rotate(${String(turn)}deg)`,
          }}
        >
          {body && <img src={body.image} alt="" className="absolute inset-0 h-full w-full" />}
          <div
            className="absolute bg-bg"
            style={{
              ...placeIn(upright, glass),
              ...(glass.mask && { mask: `url(${glass.mask}) 0 0 / 100% 100%` }),
            }}
          >
            <canvas
              ref={canvasRef}
              aria-hidden="true"
              className={cn(
                'h-full w-full transition-opacity duration-fast',
                !hasPicture && 'opacity-0',
              )}
            />
          </div>
        </div>
        <div className="absolute" style={placeIn(shown, turned(glass, upright, turn))}>
          {children}
        </div>
      </div>
    </div>
  );
}

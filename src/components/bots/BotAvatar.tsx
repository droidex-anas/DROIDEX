import { useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { BotLook, BotMood } from '@droidex/protocol';
import { Clock } from '@droidex/icons';
import { useDocumentVisible } from '../../hooks/useDocumentVisible';
import { prefersReducedMotion } from '../../lib/motion';
import { beadScale, svg } from './botGeometry';
import { BotBrows, BotEyesArt, BotMouth, BotSockets, FacePaints, type EyePose } from './BotEyes';
import { BotFaceExtraArt } from './BotExtras';
import { useBotReactions } from './botReactions';
import { PlushBody } from './plush/PlushBody';
import { plushArt, type Picture, type PlushArt } from './plush/plushArt';
import { useBotPointer } from './useBotPointer';
import './bots.css';

/** Below this size the badges and the sleeping z would only be noise. */
const DETAIL_SIZE = 32;

function moodPose(mood: BotMood): EyePose {
  if (mood === 'done') return 'happy';
  if (mood === 'asleep') return 'closed';
  return 'open';
}

function talkMode(talking: boolean | (() => number)): 'rhythm' | 'level' | undefined {
  if (talking === false) return undefined;
  return talking === true ? 'rhythm' : 'level';
}

/** A steady offset into every loop, so bots side by side never move in step. */
function phaseFor(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0;
  }
  return `${String(-(Math.abs(hash) % 1000) / 100)}s`;
}

export interface BotAvatarProps {
  look: BotLook;
  mood: BotMood;
  size?: number;
  /** Lets reactions sent to this bot play here, and keeps its loops offset from other bots'. */
  botId?: string;
  /** `true` talks to a rhythm (streaming text); a reader of 0–1 follows a live voice level. */
  talking?: boolean | (() => number);
  /** The surface behind the avatar, so a badge reads as cut out of it. */
  cutout?: string;
  /** The clock or hourglass while it waits; off where a MoodMark already says it. */
  badge?: boolean;
  /** Squishes when pressed, on its own or inside a button or link. */
  interactive?: boolean;
  /** Eyes follow the pointer when it comes near. */
  followPointer?: boolean;
}

export function BotAvatar({
  look,
  mood,
  size = 32,
  botId,
  talking = false,
  cutout = 'var(--bg)',
  badge = true,
  interactive = false,
  followPointer = true,
}: BotAvatarProps) {
  const id = useId();
  const rootRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<SVGGElement>(null);
  const faceRef = useRef<SVGGElement>(null);
  const blinkRef = useRef<SVGGElement>(null);
  const visible = useDocumentVisible();
  const reactionPose = useBotReactions(botId, bodyRef, faceRef);
  useBotPointer(rootRef, followPointer);

  useMoodBlink(blinkRef, mood);
  useTalkLevel(rootRef, talking, visible);

  const art = plushArt(look, size);
  // The last body that could be drawn whole stays on until the next one can.
  const [shown, setShown] = useState<PlushArt | null>(null);
  const bodies = shown && shown.id !== art.id ? [shown, art] : [art];
  const beads = beadScale(size);
  const detailed = size >= DETAIL_SIZE;
  const style = {
    width: size,
    height: size,
    '--bot-hue': `var(--bot-${(shown ?? art).hue})`,
    '--bot-phase': phaseFor(botId ?? `${look.shape}${look.hue}${look.eyes}${String(look.tilt)}`),
  } as CSSProperties;

  return (
    <span
      ref={rootRef}
      className="bot relative inline-flex shrink-0"
      style={style}
      data-mood={mood}
      data-talking={talkMode(talking)}
      data-pressable={interactive || undefined}
      data-paused={visible ? undefined : true}
      aria-hidden="true"
    >
      <svg viewBox="0 0 48 48" width={size} height={size} aria-hidden="true">
        <defs>
          <FacePaints id={id} scale={beads} />
        </defs>
        <g className="bot-squish">
          <g ref={bodyRef} className="bot-react">
            <g className="bot-body">
              {bodies.map((body) => (
                <PlushBody
                  key={body.id}
                  art={body}
                  hidden={body.id !== shown?.id}
                  onReady={setShown}
                />
              ))}
              {shown && (
                <Face
                  id={id}
                  look={look}
                  mood={mood}
                  pose={reactionPose ?? moodPose(mood)}
                  fur={shown.body}
                  scale={beads}
                  faceRef={faceRef}
                  blinkRef={blinkRef}
                />
              )}
              {mood === 'asleep' && detailed && <SleepingZs top={art.top} />}
            </g>
          </g>
        </g>
      </svg>
      {badge && detailed && (mood === 'needs_you' || mood === 'waiting') && (
        <WaitBadge size={size} cutout={cutout} onUser={mood === 'needs_you'} />
      )}
    </span>
  );
}

/** The face: live over the baked body, so it can look about, blink and talk. */
function Face({
  id,
  look,
  mood,
  pose,
  fur,
  scale,
  faceRef,
  blinkRef,
}: {
  id: string;
  look: BotLook;
  mood: BotMood;
  pose: EyePose;
  fur: Picture;
  scale: number;
  faceRef: RefObject<SVGGElement | null>;
  blinkRef: RefObject<SVGGElement | null>;
}) {
  const { eyes, face, tilt } = look;
  return (
    <g transform={svg`rotate(${tilt} 24 24)`}>
      <g className="bot-look">
        <g ref={faceRef} className="bot-face-react">
          <g className="bot-gaze">
            {pose === 'open' && <BotSockets id={id} eyes={eyes} scale={scale} />}
            <g ref={blinkRef} className="bot-blink">
              <BotEyesArt id={id} eyes={eyes} pose={pose} fur={fur} scale={scale} />
            </g>
            {mood === 'stuck' && <BotBrows eyes={eyes} scale={scale} />}
            <BotMouth />
            <BotFaceExtraArt id={id} face={face} eyes={eyes} />
          </g>
        </g>
      </g>
    </g>
  );
}

function SleepingZs({ top }: { top: number }) {
  return (
    <g
      fill="var(--text-secondary)"
      fontSize={7}
      fontWeight={600}
      fontFamily="var(--ui-font-family)"
    >
      <text className="bot-z" x={38} y={top + 5}>
        z
      </text>
      <text className="bot-z" x={38} y={top + 5}>
        z
      </text>
    </g>
  );
}

/** A clock when the bot waits on you; a quieter hourglass when it waits on anything else. */
function WaitBadge({ size, cutout, onUser }: { size: number; cutout: string; onUser: boolean }) {
  // A third of the bot up to 24px: past that a badge only shouts.
  const badge = Math.min(24, Math.max(12, Math.round(size * 0.36)));
  const glyph = Math.round(badge * 0.72);
  return (
    <span
      className="absolute -bottom-1 -right-1 flex rounded-full p-0.5"
      style={{ background: cutout }}
    >
      <span
        className={`flex items-center justify-center rounded-full text-bg ${onUser ? 'bg-warning' : 'bg-muted'}`}
        style={{ width: badge, height: badge }}
      >
        {onUser ? (
          <Clock size={glyph} strokeWidth={2.4} aria-hidden="true" />
        ) : (
          <svg viewBox="0 0 24 24" width={glyph} height={glyph} aria-hidden="true">
            <path
              d="M7 4h10M7 20h10M8 4c0 4 8 5 8 8s-8 4-8 8M16 4c0 4-8 5-8 8s8 4 8 8"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.2}
              strokeLinecap="round"
            />
          </svg>
        )}
      </span>
    </span>
  );
}

/** A change of mood starts with a quick blink, so it reads as the bot
 * reacting rather than snapping to a new face. */
function useMoodBlink(blinkRef: RefObject<SVGGElement | null>, mood: BotMood) {
  const shownMood = useRef(mood);
  useEffect(() => {
    if (shownMood.current === mood) return;
    shownMood.current = mood;
    if (prefersReducedMotion()) return;
    blinkRef.current?.animate(
      [
        { transform: 'scaleY(1)' },
        { transform: 'scaleY(0.1)', offset: 0.45 },
        { transform: 'scaleY(1)' },
      ],
      { duration: 220, easing: 'ease-in-out' },
    );
  }, [blinkRef, mood]);
}

/** A live voice level opens the mouth frame by frame, written straight to a
 * CSS variable so talking never re-renders React. */
function useTalkLevel(
  rootRef: RefObject<HTMLSpanElement | null>,
  talking: BotAvatarProps['talking'],
  visible: boolean,
) {
  useEffect(() => {
    const root = rootRef.current;
    if (typeof talking !== 'function' || !root || !visible || prefersReducedMotion()) return;
    let level = 0;
    let frame = requestAnimationFrame(function tick() {
      // Opens fast and closes slowly, which reads as speech rather than flicker.
      const next = Math.max(0, Math.min(1, talking()));
      level += (next - level) * (next > level ? 0.6 : 0.2);
      root.style.setProperty('--bot-talk', level.toFixed(3));
      frame = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(frame);
      root.style.removeProperty('--bot-talk');
    };
  }, [rootRef, talking, visible]);
}

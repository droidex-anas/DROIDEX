import { useEffect, useRef, useState, type RefObject } from 'react';
import type { BotGlanceDirection, BotReaction } from '@droidex/protocol';
import { prefersReducedMotion } from '../../lib/motion';
import type { EyePose } from './BotEyes';

// One bot can be on screen in several places at once (the sidebar, a thread
// header, its messages), so reactions go to the bot, and every avatar drawn
// for it plays them.

type Listener = (reaction: BotReaction) => void;
const listeners = new Map<string, Set<Listener>>();

export function reactBot(botId: string, reaction: BotReaction): void {
  listeners.get(botId)?.forEach((listener) => {
    listener(reaction);
  });
}

interface Motion {
  /** Keyframes for the whole bot, from its feet. */
  body?: Keyframe[];
  /** Keyframes for the face alone. */
  face?: Keyframe[];
  duration: number;
  pose: EyePose | null;
}

const GLANCE: Record<BotGlanceDirection, string> = {
  left: 'translate(-3.4px, 0)',
  right: 'translate(3.4px, 0)',
  up: 'translate(0, -3px)',
  down: 'translate(0, 2.6px)',
};

const REST = 'translate(0, 0)';
/** `--bot-hop` lowers it where something stands close over the bot's head. */
const HOP_TOP =
  'translateY(calc(var(--bot-hop, 1) * -9px)) scale(0.93, calc(1 + var(--bot-hop, 1) * 0.09))';

function motionFor(reaction: BotReaction): Motion {
  switch (reaction.kind) {
    case 'greet':
      return {
        duration: 900,
        pose: 'happy',
        body: [
          { transform: 'translateY(0) rotate(0deg)' },
          { transform: 'translateY(-5px) rotate(-6deg)', offset: 0.25 },
          { transform: 'translateY(0) rotate(6deg)', offset: 0.5 },
          { transform: 'translateY(-2px) rotate(-3deg)', offset: 0.72 },
          { transform: 'translateY(0) rotate(0deg)' },
        ],
      };
    case 'nod':
      return {
        duration: 620,
        pose: 'happy',
        face: [
          { transform: REST },
          { transform: 'translate(0, 2.4px)', offset: 0.25 },
          { transform: 'translate(0, -0.4px)', offset: 0.45 },
          { transform: 'translate(0, 2.4px)', offset: 0.7 },
          { transform: REST },
        ],
      };
    case 'hop':
      return {
        duration: 720,
        pose: 'happy',
        body: [
          { transform: 'translateY(0) scale(1, 1)', easing: 'ease-out' },
          { transform: 'translateY(0) scale(1.12, 0.84)', offset: 0.18, easing: 'ease-out' },
          { transform: HOP_TOP, offset: 0.46, easing: 'ease-in' },
          { transform: 'translateY(0) scale(1.07, 0.92)', offset: 0.74, easing: 'ease-out' },
          { transform: 'translateY(0) scale(1, 1)' },
        ],
      };
    case 'wince':
      return {
        duration: 560,
        pose: 'squeeze',
        body: [
          { transform: 'translateX(0)' },
          { transform: 'translateX(-2px)', offset: 0.15 },
          { transform: 'translateX(2px)', offset: 0.35 },
          { transform: 'translateX(-1.4px)', offset: 0.55 },
          { transform: 'translateX(0.8px)', offset: 0.75 },
          { transform: 'translateX(0)' },
        ],
      };
    case 'attend':
      return {
        duration: 1100,
        pose: null,
        body: [
          { transform: 'translateY(0) scale(1, 1)' },
          { transform: 'translateY(-2px) scale(0.96, 1.07)', offset: 0.3 },
          { transform: 'translateY(0) scale(1, 1)', offset: 0.6 },
        ],
        face: [
          { transform: REST },
          { transform: 'translate(0, -2.6px)', offset: 0.25 },
          { transform: 'translate(0, -2.6px)', offset: 0.8 },
          { transform: REST },
        ],
      };
    case 'glance':
      return {
        duration: 1200,
        pose: null,
        face: [
          { transform: REST },
          { transform: GLANCE[reaction.direction], offset: 0.18 },
          { transform: GLANCE[reaction.direction], offset: 0.82 },
          { transform: REST },
        ],
      };
  }
}

/**
 * Plays the reactions sent to `botId` on this avatar's body and face groups,
 * and returns the eye pose a reaction holds while it runs. A new reaction
 * cuts the running one short. Under reduced motion only the pose changes.
 */
export function useBotReactions(
  botId: string | undefined,
  body: RefObject<SVGGElement | null>,
  face: RefObject<SVGGElement | null>,
): EyePose | null {
  const [pose, setPose] = useState<EyePose | null>(null);
  const running = useRef<{ animations: Animation[]; timer: number } | null>(null);

  useEffect(() => {
    if (!botId) return;
    const stop = () => {
      if (!running.current) return;
      running.current.animations.forEach((animation) => {
        animation.cancel();
      });
      window.clearTimeout(running.current.timer);
      running.current = null;
    };
    const play: Listener = (reaction) => {
      stop();
      const motion = motionFor(reaction);
      const animations: Animation[] = [];
      if (!prefersReducedMotion()) {
        const timing = { duration: motion.duration, easing: 'ease-in-out' };
        if (motion.body && body.current) animations.push(body.current.animate(motion.body, timing));
        if (motion.face && face.current) animations.push(face.current.animate(motion.face, timing));
      }
      setPose(motion.pose);
      const timer = window.setTimeout(() => {
        running.current = null;
        setPose(null);
      }, motion.duration);
      running.current = { animations, timer };
    };

    let set = listeners.get(botId);
    if (!set) {
      set = new Set();
      listeners.set(botId, set);
    }
    set.add(play);
    return () => {
      stop();
      setPose(null);
      set.delete(play);
      if (set.size === 0) listeners.delete(botId);
    };
  }, [botId, body, face]);

  return pose;
}

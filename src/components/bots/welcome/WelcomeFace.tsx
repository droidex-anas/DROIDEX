import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import type { BotLook } from '@droidex/protocol';
import { SPRING, prefersReducedMotion } from '../../../lib/motion';
import { BotAvatar } from '../BotAvatar';
import { FACE_FLIGHT, FACE_LAYOUT_ID } from '../chat/BotHeader';
import { flyHome, flyOut } from './flight';
import { SpeechTail } from './SpeechTail';
import type { WelcomeLayout } from './welcomeLayout';

/** Reactions in the welcome go to this face alone, not to the one in the sidebar. */
export const WELCOME_BOT_ID = 'bot-welcome';
const SPEAK_MS = 900;
/** Heavier than a control, so its whole body goes with the look. */
const LEAN = { type: 'spring', stiffness: 170, damping: 18 } as const;

/** The bot, on stage the whole time. */
export function WelcomeFace({
  look,
  line,
  lean,
  layout,
  arrives,
  onHome,
}: {
  look: BotLook;
  /** What it says; null while it still sleeps. */
  line: string | null;
  /** How far it leans over to someone: -1 all the way left, 1 all the way right. */
  lean: number;
  layout: WelcomeLayout;
  /** It comes out of its row in the sidebar. */
  arrives: boolean;
  /** Set once it is to fly home to its row, and called when it is there. */
  onHome?: () => void;
}) {
  const talking = useSpeaking(line);
  const { size, top, across } = layout.face;
  const face = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!arrives || !face.current || prefersReducedMotion()) return;
    const flight = flyOut(face.current);
    return () => {
      flight?.cancel();
    };
  }, [arrives]);
  const leaving = onHome !== undefined;
  const arrived = useRef(onHome);
  arrived.current = onHome;
  useEffect(() => {
    if (!leaving || !face.current) return;
    const there = () => arrived.current?.();
    if (prefersReducedMotion()) there();
    else flyHome(face.current).then(there, there);
  }, [leaving]);
  return (
    <div
      ref={face}
      className="bot-welcome-face"
      style={{
        top,
        left: `calc(${String(across * 100)}% - ${String(size / 2)}px)`,
        width: size,
        height: size,
      }}
    >
      <motion.div layoutId={FACE_LAYOUT_ID} transition={FACE_FLIGHT}>
        <motion.div
          animate={{ rotate: lean * 7, x: lean * size * 0.05 }}
          transition={LEAN}
          className="origin-bottom"
        >
          <BotAvatar
            look={look}
            mood={line === null ? 'asleep' : 'idle'}
            size={size}
            botId={WELCOME_BOT_ID}
            talking={talking}
            interactive
          />
        </motion.div>
      </motion.div>
    </div>
  );
}

/** What it says, over its head, so nothing it says ever pulls the stage to one side. */
export function WelcomeSpeech({ line, top }: { line: string; top?: number }) {
  return (
    <div className="bot-welcome-speech" style={{ top }} aria-live="polite">
      <motion.p
        key={line}
        initial={{ opacity: 0, y: 8, scale: 0.94 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={SPRING.press}
        className="bot-bubble-shape relative bg-elevated px-4 py-2 text-prose text-primary"
      >
        {line}
        <SpeechTail className="bot-welcome-tail fill-elevated" />
      </motion.p>
    </div>
  );
}

/** Its mouth moves for a moment each time it says something new. */
export function useSpeaking(line: string | null): boolean {
  const [talking, setTalking] = useState(false);
  useEffect(() => {
    if (line === null) return;
    setTalking(true);
    const timer = setTimeout(() => {
      setTalking(false);
    }, SPEAK_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [line]);
  return talking;
}

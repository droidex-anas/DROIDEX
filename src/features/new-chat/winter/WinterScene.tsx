import { useEffect, useMemo, useRef } from 'react';
import { motion, useIsPresent, useReducedMotion } from 'framer-motion';
import type { ProviderKind } from '@droidex/protocol';
import { useStoreSelector } from '../../../hooks/useStore';
import { HARNESS_ART_COLORS } from '../../../lib/themeTokens';
import { markPoints } from './markPoints';
import { useSeasonTime, type WinterSeason } from './season';
import { newYearSign } from './sign';
import { WinterStage } from './stage';
import { BACKDROP_FADE } from '../backdropFade';

/** Snow, firs and what a click does with them, behind a chat that has not started. */
export function WinterScene({
  season,
  provider,
  paused,
}: {
  season: WinterSeason;
  provider: ProviderKind;
  paused: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const skyRef = useRef<HTMLCanvasElement>(null);
  const groundRef = useRef<HTMLCanvasElement>(null);
  const airRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<WinterStage | null>(null);
  const still = useReducedMotion() ?? false;
  // A scene on its way out no longer plays.
  const running = useIsPresent() && !paused;
  const bg = useStoreSelector((state) => state.theme.bg);
  const fg = useStoreSelector((state) => state.theme.fg);
  const hue = HARNESS_ART_COLORS[provider];
  const time = useSeasonTime();
  const { text, secondsLeft } = newYearSign(time);
  const mark = useMemo(() => markPoints(provider), [provider]);
  const look = useRef({ bg, fg, hue, mark });

  useEffect(() => {
    const page = hostRef.current?.closest<HTMLElement>('[data-tile-id]');
    if (!page || !skyRef.current || !groundRef.current || !airRef.current) return;
    const stage = new WinterStage(
      page,
      skyRef.current,
      groundRef.current,
      airRef.current,
      season,
      look.current,
      still,
    );
    stageRef.current = stage;
    return () => {
      stage.stop();
      stageRef.current = null;
    };
  }, [season, still]);

  useEffect(() => {
    look.current = { bg, fg, hue, mark };
    stageRef.current?.setLook(look.current);
  }, [bg, fg, hue, mark]);

  useEffect(() => {
    stageRef.current?.setRunning(running);
  }, [running, season, still]);

  useEffect(() => {
    if (season === 'new-year') stageRef.current?.setSign({ text, secondsLeft });
  }, [text, secondsLeft, season, still]);

  return (
    <motion.div
      ref={hostRef}
      className="absolute inset-0"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={BACKDROP_FADE}
    >
      <canvas
        ref={skyRef}
        className="absolute inset-0 size-full opacity-0 transition-opacity duration-1000 data-[shown]:opacity-100"
      />
      <canvas ref={groundRef} className="absolute inset-0 size-full" />
      <canvas ref={airRef} className="absolute inset-0 size-full" />
    </motion.div>
  );
}

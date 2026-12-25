import { useCallback, useEffect, useRef, useState } from 'react';

const FILES = import.meta.glob<string>('./sound/*.webm', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
});
const VOLUME = 0.6;
const FADE_MS = 900;
const LATE_S = 0.05;

/**
 * The film's sound. The music runs on beneath the clips, however long you take to
 * press, and fades as the film gives way; a clip's effects start with its picture.
 */
export function useFilmSound() {
  const [muted, setMuted] = useState(false);
  const sounds = useRef<Partial<Record<string, HTMLAudioElement>>>({});

  useEffect(() => {
    const loaded = Object.entries(FILES).map(([path, src]) => {
      const audio = new Audio(src);
      audio.volume = VOLUME;
      return [path, audio] as const;
    });
    sounds.current = Object.fromEntries(loaded);
    return () => {
      loaded.forEach(([, audio]) => {
        fadeOut(audio);
      });
    };
  }, []);

  const hush = useCallback((quiet: boolean) => {
    setMuted(quiet);
    Object.values(sounds.current).forEach((audio) => {
      if (audio) audio.muted = quiet;
    });
  }, []);

  const play = useCallback(
    async (name: string, picture: HTMLVideoElement) => {
      const audio = sounds.current[`./sound/${name}.webm`];
      if (!audio?.paused) return;
      try {
        await audio.play();
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== 'NotAllowedError') return;
        // A browser keeps sound back until you press something: play on in silence, in step.
        hush(true);
        await audio.play().catch(() => undefined);
      }
      // Slow to load, it joins where the picture has got to.
      if (picture.currentTime - audio.currentTime > LATE_S) audio.currentTime = picture.currentTime;
    },
    [hush],
  );

  return { muted, hush, play };
}

function fadeOut(audio: HTMLAudioElement) {
  const start = performance.now();
  const step = (now: number) => {
    const left = Math.max(0, 1 - (now - start) / FADE_MS);
    audio.volume = Math.min(VOLUME, VOLUME * left);
    if (left > 0) requestAnimationFrame(step);
    else audio.pause();
  };
  requestAnimationFrame(step);
}

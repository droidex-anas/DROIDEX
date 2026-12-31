import { Suspense } from 'react';
import type { BotLook, BotMood } from '@droidex/protocol';
import { LazyBotAvatar } from '../../components/bots/LazyBotAvatar';

/** A teammate's face. It holds its place until its pictures are here, and rests unless it is at work. */
export function TeammateFace({
  look,
  size,
  mood = 'idle',
}: {
  look: BotLook;
  size: number;
  mood?: BotMood;
}) {
  return (
    <span data-bot-rests className="flex shrink-0" style={{ width: size, height: size }}>
      <Suspense fallback={null}>
        <LazyBotAvatar look={look} mood={mood} size={size} badge={false} followPointer={false} />
      </Suspense>
    </span>
  );
}

/** The face where a list draws its icons, a little larger than they are. */
export const faceIcon = (look: BotLook) =>
  function FaceIcon({ className }: { className?: string }) {
    return (
      <span className={`flex items-center justify-center ${className ?? ''}`}>
        <TeammateFace look={look} size={22} />
      </span>
    );
  };

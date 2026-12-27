// The new-chat home (spec §4): every new chat, Chat or Design, centres one
// composer. Its heading sits above and its starting points below, and the
// Chat | Design switch swaps only those, so the composer never moves. The first
// send carries the composer to the foot of its column.

import { Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ProductSwitch } from './composer/ProductSwitch';
import type { NewChatStart } from './chatViewState';
import { useStoreDispatch } from '../hooks/useStore';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { preloadLazySurface } from '../lib/chunkPreloader';
import { LazyCanvasTabName, LazyDesignStart } from '../lib/lazySurfaces';
import { NewChatMark } from '../features/new-chat/NewChatMark';
import { useSeasonTime } from '../features/new-chat/winter/season';
import { SuggestionLines } from '../features/suggestions/SuggestionLines';

function daypart(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}

type Greeting = (folder?: string) => string;

const build = (folder?: string) => `What should we build${folder ? ` in ${folder}` : ''}?`;

// A fresh chat picks one of these at random so the home doesn't feel static.
// Only the brand mark uses the pixel font; the greeting stays in the normal UI
// font, large and readable.
const GREETINGS: Greeting[] = [
  (folder) => `Good ${daypart()}. ${build(folder)}`,
  () => 'What do you want to build today?',
  () => 'Ready when you are. Pick a starting point, or just type.',
];
const NEW_YEAR_GREETING: Greeting = (folder) => `Happy New Year. ${build(folder)}`;

// What a design's first send opens, fetched while its home is up so the
// board and its column arrive whole instead of in pieces.
function warmDesign() {
  for (const surface of [
    'designStart',
    'canvas',
    'canvasChatBootstrap',
    'designColumnHeader',
  ] as const) {
    preloadLazySurface(surface);
  }
}

function swapKey(start: NewChatStart): string {
  return start.kind === 'design' ? `design:${start.canvasId ?? 'new'}` : start.kind;
}

/**
 * What a switch replaces cross-fades in place, with a 2px blur (feel.md):
 * both sit in one grid cell while it plays, so nothing around them moves.
 */
function Swap({
  start,
  align,
  children,
}: {
  start: NewChatStart;
  align: 'items-end' | 'items-start';
  children: ReactNode;
}) {
  return (
    <div className={`grid w-full ${align}`}>
      <AnimatePresence initial={false}>
        <motion.div
          key={swapKey(start)}
          className="col-start-1 row-start-1 flex min-w-0 flex-col items-center"
          initial={{ opacity: 0, filter: 'blur(2px)' }}
          animate={{
            opacity: 1,
            filter: 'blur(0px)',
            transition: { duration: 0.2, ease: 'easeOut', delay: 0.04 },
          }}
          exit={{ opacity: 0, filter: 'blur(2px)', transition: { duration: 0.12, ease: 'easeIn' } }}
        >
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

/** Above the composer: what this new chat is for, resting on the composer. */
export function NewChatHeading({ start, folder }: { start: NewChatStart; folder?: string }) {
  const [usual] = useState(() => GREETINGS[Math.floor(Math.random() * GREETINGS.length)]);
  const today = useSeasonTime();
  const newYearsDay = today.getMonth() === 0 && today.getDate() === 1;
  const greeting = newYearsDay ? NEW_YEAR_GREETING : usual;
  return (
    // A short tile scrolls the heading instead of clipping its top.
    <div className="flex min-h-full flex-col items-center justify-end px-8 pb-8 pt-6 short:pb-4 short:pt-2">
      <div className="droid-rise">
        <NewChatMark />
      </div>
      <div className="droid-rise mt-6 w-full short:mt-3" style={{ animationDelay: '90ms' }}>
        <Swap start={start} align="items-end">
          <h1 className="max-w-lg text-center text-heading text-primary">
            {start.kind === 'chat' && greeting(folder)}
            {start.kind === 'design' &&
              (start.canvasId === null ? (
                'What should we design?'
              ) : (
                <>
                  New chat on{' '}
                  <Suspense fallback="this canvas">
                    <LazyCanvasTabName canvasId={start.canvasId} fallback="this canvas" />
                  </Suspense>
                </>
              ))}
          </h1>
        </Swap>
      </div>
    </div>
  );
}

/**
 * Below the composer: the Chat | Design switch where the tab can hold either,
 * then this product's starting points.
 */
export function NewChatStarters({
  start,
  switchable,
  onPreview,
}: {
  start: NewChatStart;
  switchable: boolean;
  onPreview: (prompt: string | null) => void;
}) {
  const dispatch = useStoreDispatch();
  const product = start.kind === 'design' ? 'design' : 'chat';
  // Design is a desktop surface; a phone offers chat alone.
  const { phone } = useViewportLayout();
  useEffect(() => {
    if (product === 'design') warmDesign();
  }, [product]);
  // Another start opens at its top. Left scrolled, the list would keep its edge
  // fade over the switch once shorter content no longer scrolls.
  const listRef = useRef<HTMLDivElement>(null);
  const shown = swapKey(start);
  useLayoutEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [shown]);

  return (
    // Grows a little more than the view above it, which lifts the composer
    // just above the middle of the page, where the eye expects it. Its scrollbar
    // gutters hang outside, so it keeps the composer's edges in a narrow tile.
    <div
      ref={listRef}
      className="new-chat-starters scrollbar-gutter-both scroll-fade-y -mx-1.5 min-h-0 overflow-y-auto px-6"
      style={{ flex: '1.25 1 0%' }}
    >
      <div
        className="droid-rise mx-auto flex w-full max-w-composer flex-col items-center gap-6 pb-10 pt-2 short:gap-2 short:pt-1"
        style={{ animationDelay: '160ms' }}
      >
        {switchable && !phone && (
          // Reaching for the switch starts Design's load before the press.
          <div onPointerEnter={warmDesign} onFocus={warmDesign}>
            <ProductSwitch
              product={product}
              onSwitch={(mode) => {
                dispatch({ type: 'SET_DRAFT_PRODUCT', mode });
              }}
            />
          </div>
        )}
        <Swap start={start} align="items-start">
          {start.kind === 'chat' && <SuggestionLines cwd={start.cwd} />}
          {start.kind === 'design' && start.canvasId === null && (
            <Suspense fallback={null}>
              <LazyDesignStart onPreview={onPreview} />
            </Suspense>
          )}
        </Swap>
      </div>
    </div>
  );
}

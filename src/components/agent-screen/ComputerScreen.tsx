import { useEffect, useState, type CSSProperties } from 'react';
import type { ComputerUsePictureEvent, TranscriptEvent } from '@droidex/protocol';
import { ComputerUse } from '@droidex/icons';
import { bridge } from '../../lib/bridge';
import { requestComputerUsePicture } from '../../lib/commands';
import { imageSrc } from '../../lib/localImage';
import { AgentCursor } from '../AgentCursor';
import design from '../browser/browserAgentCursorDesign.json';
import { ImageLightbox } from '../media/ImageLightbox';
import { useStoreDispatch } from '../../hooks/useStore';
import { Button } from '../ui/Button';
import { ScreenNotice } from './ScreenCard';

const FILL = { width: '100%', height: '100%' };
const SCREEN_RATIO = 16 / 10;

// The whole picture inside the screen, at its own shape.
function fitted({ width, height }: { width: number; height: number }): CSSProperties {
  const ratio = width / height;
  return { aspectRatio: ratio, [ratio > SCREEN_RATIO ? 'width' : 'height']: '100%' };
}

/**
 * The app an agent works in, pictured again after each of its steps, with the
 * agent's cursor where it last acted. Codex's own computer use sends its
 * pictures in the transcript instead.
 */
export function ComputerScreen({
  events,
  app,
  working,
}: {
  events: TranscriptEvent[];
  /** The app the agent is in, where DROIDEX can picture it. */
  app?: string;
  working: boolean;
}) {
  const dispatch = useStoreDispatch();
  const appSessionId = events[0].appSessionId;
  const [latest, setLatest] = useState<ComputerUsePictureEvent | null>(null);
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const results = events.filter((event) => event.kind === 'tool_result');

  useEffect(
    () =>
      bridge.subscribe((event) => {
        if (
          event.type === 'computerUse.picture' &&
          event.appSessionId === appSessionId &&
          event.app === app
        )
          setLatest(event);
      }),
    [appSessionId, app],
  );
  useEffect(() => {
    if (app) requestComputerUsePicture(appSessionId, app);
  }, [appSessionId, app, results.length]);

  const sent = results.findLast((event) => event.images?.length)?.images?.at(-1);
  const answer = latest?.app === app ? latest : null;
  const picture = answer?.picture;
  const image = app ? picture?.image : sent;
  const isDue = working || (app !== undefined && !answer);
  const src = image ? imageSrc(image) : null;
  if (answer?.isRefused)
    return (
      <ScreenNotice
        icon={<ComputerUse className="size-icon-lg" aria-hidden="true" />}
        action={
          <Button
            size="sm"
            onClick={() => {
              dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Computer use' } });
            }}
          >
            Open Settings
          </Button>
        }
      >
        To watch the app here, allow Screen Recording, then restart DROIDEX.
      </ScreenNotice>
    );
  if (!src)
    return (
      <ScreenNotice icon={<ComputerUse className="size-icon-lg" aria-hidden="true" />}>
        {isDue ? 'Waiting for the app…' : 'No picture of this app right now.'}
      </ScreenNotice>
    );
  return (
    <>
      <button
        type="button"
        aria-label="Enlarge the picture"
        className="absolute inset-0 flex items-center justify-center"
        onClick={() => {
          setEnlarged(src);
        }}
      >
        <span className="relative" style={picture ? fitted(picture) : FILL}>
          <img
            src={src}
            alt={app ? `${app} now` : 'The agent’s latest screenshot'}
            draggable={false}
            className="h-full w-full select-none object-contain"
          />
          {picture?.cursor && (
            // As large as the picture, so a share of itself is a share of the app's window.
            <span
              aria-hidden
              className="agent-cursor pointer-events-none absolute inset-0"
              style={
                {
                  transform: `translate(${String(picture.cursor.x * 100)}%, ${String(picture.cursor.y * 100)}%)`,
                  '--glide': '220ms',
                } as CSSProperties
              }
            >
              <AgentCursor
                size={design.size.min}
                working={working}
                agent={{ name: latest?.agent ?? 'Agent' }}
              />
            </span>
          )}
        </span>
      </button>
      {enlarged && (
        <ImageLightbox
          src={enlarged}
          label="Computer use"
          onClose={() => {
            setEnlarged(null);
          }}
        />
      )}
    </>
  );
}

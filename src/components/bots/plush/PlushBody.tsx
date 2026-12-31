import { useId, useLayoutEffect, useRef } from 'react';
import { svg } from '../botGeometry';
import type { Picture, PlushArt } from './plushArt';

declare global {
  // Chromium has it, as on an HTML image; TypeScript's DOM types do not yet.
  interface SVGImageElement {
    decode(): Promise<void>;
  }
}

function plushImage({ src, ...box }: Picture) {
  return <image key={src} href={src} {...box} />;
}

/** A bot without its face. One that loads stays hidden until every picture can be drawn. */
export function PlushBody({
  art,
  hidden,
  onReady,
}: {
  art: PlushArt;
  hidden: boolean;
  onReady: (art: PlushArt) => void;
}) {
  const clip = useId();
  const group = useRef<SVGGElement>(null);
  // Not load events: a cached picture can load before React has committed the image.
  useLayoutEffect(() => {
    if (!art.loads) return;
    const images = group.current?.querySelectorAll('image') ?? [];
    let current = true;
    void Promise.allSettled([...images].map((image) => image.decode())).then(() => {
      if (current) onReady(art);
    });
    return () => {
      current = false;
    };
    // The caller keys this by art.id, so its pictures never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the same art arrives as a new object each render
  }, []);
  return (
    <g ref={group} visibility={hidden ? 'hidden' : undefined}>
      {art.behind.map(plushImage)}
      {art.hat && (
        <clipPath id={clip}>
          {/* Everything but the inside of the hat, so no lobe of the head pokes through it. */}
          <path d={svg`M-8 -24H${art.hat.left}V${art.hat.brim}H${art.hat.right}V-24H56V56H-8Z`} />
        </clipPath>
      )}
      <g clipPath={art.hat ? `url(#${clip})` : undefined}>{plushImage(art.body)}</g>
      <g
        className={art.sways ? 'bot-stalk' : undefined}
        style={{ transformOrigin: svg`24px ${art.top + 1.5}px` }}
      >
        {art.worn.map(plushImage)}
      </g>
    </g>
  );
}

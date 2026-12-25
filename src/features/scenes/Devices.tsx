import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../../components/ui/cn';
import './scenes.css';

/**
 * Draws a scene at the size it was designed for and scales it as one picture to
 * the room it gets, so nothing inside it ever wraps differently.
 */
export function SceneScale({
  width,
  height,
  max,
  children,
}: {
  width: number;
  height: number;
  /** How far past its own size it may grow. */
  max: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const fit = () => {
      setScale(Math.min(max, box.clientWidth / width, box.clientHeight / height));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => {
      observer.disconnect();
    };
  }, [height, max, width]);
  return (
    <div ref={ref} className="grid size-full place-items-center overflow-hidden">
      <div className="relative" style={{ width: width * scale, height: height * scale }}>
        <div
          className="absolute left-0 top-0 origin-top-left"
          style={{ width, height, transform: `scale(${String(scale)})` }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export function SceneWindow({
  title,
  className,
  style,
  children,
}: {
  title?: string;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className={cn('scene-window flex flex-col overflow-hidden', className)} style={style}>
      <div className="relative flex shrink-0 items-center gap-2 px-3 py-3">
        <span className="scene-light" />
        <span className="scene-light" />
        <span className="scene-light" />
        {title && (
          <span className="absolute inset-x-0 text-center text-caption text-muted">{title}</span>
        )}
      </div>
      <div className="relative min-h-0 flex-1">{children}</div>
    </div>
  );
}

export function ScenePhone({
  className,
  style,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div className={cn('scene-phone', className)} style={style}>
      <div className="scene-phone-screen">
        <span className="scene-island" />
        {children}
      </div>
    </div>
  );
}

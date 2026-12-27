import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';
import { prefersReducedMotion } from '../../lib/motion';

/** The row or section a search has led to. Each pick is a new object, so picking it again scrolls back to it. */
export const FoundContext = createContext<{ label: string } | undefined>(undefined);

/** Whether a search led to what has this title. It then scrolls itself into view. */
export function useFound(
  title: ReactNode,
): [ref: RefObject<HTMLDivElement | null>, found: boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const target = useContext(FoundContext);
  const found = target?.label === title ? target : undefined;
  useEffect(() => {
    if (!found) return;
    ref.current?.scrollIntoView({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [found]);
  return [ref, found !== undefined];
}

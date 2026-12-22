import { useEffect, useRef } from 'react';
import { pushEscapeLayer } from './escapeStack';

/** While `active`, Escape runs `onEscape` and goes no further, such as to the dialog around it. */
export function useEscapeLayer(active: boolean, onEscape: () => void): void {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(
    () =>
      active
        ? pushEscapeLayer(() => {
            latest.current();
          })
        : undefined,
    [active],
  );
}

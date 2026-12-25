import type { ReactNode } from 'react';

/** The bar that floats over a page, a picture or a board. See docs/design-system/components/Board.md. */
export function FloatingBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      className="inline-flex select-none items-center gap-1 rounded-lg bg-raised p-1 shadow-sm"
      // What it acts on keeps its selection and focus.
      onMouseDown={(event) => {
        event.preventDefault();
      }}
    >
      {children}
    </div>
  );
}

FloatingBar.Divider = function FloatingBarDivider() {
  return <span aria-hidden="true" className="mx-1 h-4 w-px bg-divider" />;
};

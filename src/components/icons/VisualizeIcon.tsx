import { Visualize } from '@droidex/icons';

// The Visualize plugin's mark keeps its pink wherever it sits, including muted
// menu rows, so callers only set the size through className.
export function VisualizeIcon({ className }: { className?: string }) {
  return <Visualize className={className} style={{ color: 'var(--visualize-mark)' }} />;
}

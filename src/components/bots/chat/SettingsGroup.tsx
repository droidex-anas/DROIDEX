import type { ReactNode } from 'react';

/** Rows that belong together in the bot's Customize tab. */
export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col">
      {title && <h3 className="px-3 pb-1 text-label text-muted">{title}</h3>}
      {children}
    </section>
  );
}

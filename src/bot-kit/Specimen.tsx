import type { ReactNode } from 'react';
import { Badge } from '../components/ui/Badge';
import { cn } from '../components/ui/cn';
import { SectionHeader } from '../components/ui/SectionHeader';

export function Section({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section>
      <SectionHeader title={title} description={description} />
      <div className="mt-4 bot-columns items-start gap-6">{children}</div>
    </section>
  );
}

/** One part of the Bot's UI, live, under the name you import it by. */
export function Specimen({
  name,
  from,
  unused = false,
  wide = false,
  children,
}: {
  name: string;
  /** Its file, from `src/components/`. */
  from: string;
  /** Drawn and ready, but the app shows it nowhere yet. */
  unused?: boolean;
  /** Takes the whole row. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <figure className={cn('min-w-0', wide && 'col-span-full')}>
      <figcaption className="flex h-control-sm items-center gap-2 pb-1">
        <code className="shrink-0 text-code text-primary">{name}</code>
        <span className="min-w-0 flex-1 truncate text-caption text-muted">{from}</span>
        {unused && <Badge>Not in the app yet</Badge>}
      </figcaption>
      {children}
    </figure>
  );
}

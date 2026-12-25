import type { ReactNode } from 'react';
import { Card } from '../../ui/Card';

/** One part of a job's page: its name and a card of rows. */
export function JobPart({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h3 className="pb-2 text-label text-muted">{title}</h3>
      <Card className="bot-card overflow-hidden py-1.5">{children}</Card>
    </section>
  );
}

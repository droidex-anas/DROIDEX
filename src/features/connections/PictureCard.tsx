import type { ReactNode } from 'react';
import { Card } from '../../components/ui/Card';

/** What a part of Connections is for, before it is set up: its picture, a title, a line and the way in. */
export function PictureCard({
  picture,
  title,
  line,
  children,
}: {
  picture: ReactNode;
  title: string;
  line: string;
  children: ReactNode;
}) {
  return (
    <Card>
      {picture}
      <div className="flex flex-col items-center px-12 pb-8 pt-6 text-center">
        <h2 className="text-balance text-heading text-primary">{title}</h2>
        <p className="mb-6 mt-2 text-balance text-body text-secondary">{line}</p>
        {children}
      </div>
    </Card>
  );
}

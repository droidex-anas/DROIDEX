import type { ComponentProps } from 'react';
import { cn } from '../ui/cn';

/** The large title that opens and closes a first-run setup (rules.md "Setup only"). */
export function SetupTitle({ className, ...rest }: ComponentProps<'h1'>) {
  return <h1 {...rest} className={cn('text-hero text-primary', className)} />;
}

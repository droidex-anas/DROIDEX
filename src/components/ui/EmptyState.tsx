import type { HTMLAttributes, ReactNode, Ref } from 'react';
import type { IconComponent } from '@droidex/icons';
import { cn } from './cn';

interface EmptyStateBaseProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  ref?: Ref<HTMLDivElement>;
  title: ReactNode;
  /** One line that says what to do next. */
  description: ReactNode;
  /** At most one action. */
  children?: ReactNode;
}

// A 20px icon leads the headline, or a richer picture, such as a diagram of
// the feature, takes the icon's place.
type EmptyStateProps = EmptyStateBaseProps &
  ({ icon: IconComponent; illustration?: never } | { illustration: ReactNode; icon?: never });

// What a screen or a list shows when it has nothing in it
// (components/EmptyState.md): centred, with an icon or an illustration, a
// headline, a line of help and at most one action.
export function EmptyState({
  ref,
  icon: Icon,
  illustration,
  title,
  description,
  className,
  children,
  ...rest
}: EmptyStateProps) {
  return (
    <div
      ref={ref}
      {...rest}
      className={cn('flex flex-col items-center py-10 text-center', className)}
    >
      {Icon ? (
        <Icon aria-hidden="true" className="size-icon-md text-muted" />
      ) : (
        <div className="mb-5">{illustration}</div>
      )}
      <h2 className="mt-3 text-balance text-prose font-semibold text-primary">{title}</h2>
      <p className="mt-1 text-balance text-body text-muted">{description}</p>
      {children ? <div className="mt-4 flex flex-col items-center">{children}</div> : null}
    </div>
  );
}

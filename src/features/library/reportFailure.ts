import { toast } from '../../lib/toast';

/** Says why an action the user asked for failed, for a control that does not wait on it. */
export function reportFailure(work: Promise<unknown>): void {
  work.catch((cause: unknown) => {
    toast.error(cause instanceof Error ? cause.message : 'That did not work. Try again.');
  });
}

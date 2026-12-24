import { useStandingToast } from '../../hooks/useStandingToast';

export type SetupBannerKind = 'blocker' | 'update';

/** Says that setup is unfinished, in the toast corner with the app's other notices. */
export default function SetupBanner({
  kind,
  message,
  actionLabel,
  onAction,
  onDismiss,
}: {
  kind: SetupBannerKind;
  message: string;
  actionLabel: string;
  onAction: () => void;
  onDismiss?: () => void;
}) {
  useStandingToast({
    message,
    variant: kind === 'blocker' ? 'warning' : 'info',
    action: { label: actionLabel, run: onAction },
    ...(onDismiss ? { onClose: onDismiss } : {}),
  });
  return null;
}

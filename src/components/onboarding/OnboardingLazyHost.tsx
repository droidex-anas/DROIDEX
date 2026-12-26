import { Component, Suspense, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import type { OnboardingController } from '../../hooks/useOnboarding';
import { toast } from '../../lib/toast';
import { OnboardingSkeleton } from '../skeletons/WorkspaceSkeletons';
import { LazyOnboardingWizard } from '../../lib/lazySurfaces';

// A wizard that fails to render must not strand first run behind a blank
// screen — and must not crash-loop on every launch. Finishing onboarding
// opens the app once, with a toast saying setup can be done from Settings.
class OnboardingErrorBoundary extends Component<
  { controller: OnboardingController; onComplete: () => void; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('Onboarding failed to render', error);
    void this.props.controller
      .patch({ completed: true })
      .catch(() => undefined)
      .then(() => {
        toast.error('Setup hit a problem. Everything it offers is also in Settings.');
        this.props.onComplete();
      });
  }

  render() {
    if (this.state.failed) return null;
    return this.props.children;
  }
}

// Sync motion shell so App's AnimatePresence can run enter/exit while the wizard
// chunk loads behind an in-layout skeleton.
export function OnboardingLazyHost({
  controller,
  onComplete,
}: {
  controller: OnboardingController;
  onComplete: () => void;
}) {
  return (
    <motion.div
      className="fixed inset-0 z-50 flex flex-col bg-bg text-primary"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.35 }}
    >
      <OnboardingErrorBoundary controller={controller} onComplete={onComplete}>
        <Suspense fallback={<OnboardingSkeleton />}>
          <LazyOnboardingWizard controller={controller} onComplete={onComplete} />
        </Suspense>
      </OnboardingErrorBoundary>
    </motion.div>
  );
}

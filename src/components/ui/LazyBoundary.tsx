import { Component, Suspense, type ReactNode } from 'react';

interface Props {
  error?: ReactNode;
  loading?: ReactNode;
  children: ReactNode;
  onError?: (error: Error) => void;
}

// Contains a failed lazy chunk inside the surface that asked for it instead of
// unmounting the whole app. Chromium caches a rejected import URL for the
// document's lifetime, so remounting replays the cached rejection; recovery
// means reloading the window, which the surface's error copy must say.
export class LazyBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    this.props.onError?.(error);
  }

  render() {
    if (this.state.failed) return this.props.error;
    return <Suspense fallback={this.props.loading}>{this.props.children}</Suspense>;
  }
}

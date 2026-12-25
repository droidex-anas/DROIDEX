import { holdsWords } from '../../lib/holdsWords';

const QUIET_SECONDS = 5;

/** Waits until nobody has been in the middle of something for a few seconds. */
export function whenYouPause(then: () => void): () => void {
  let quiet = 0;
  const timer = setInterval(() => {
    quiet = isBusy() ? 0 : quiet + 1;
    if (quiet < QUIET_SECONDS) return;
    clearInterval(timer);
    then();
  }, 1_000);
  return () => {
    clearInterval(timer);
  };
}

function isBusy(): boolean {
  const focused = document.activeElement;
  return (
    navigator.userActivation.isActive ||
    holdsWords(focused) ||
    // What is pressed in a web page never reaches this one.
    focused?.tagName === 'WEBVIEW' ||
    document.querySelector('[aria-modal="true"]') !== null
  );
}

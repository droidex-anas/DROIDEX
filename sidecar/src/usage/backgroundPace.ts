const MAX_REST_MS = 1_000;

/**
 * Indexing shares the computer with whatever its owner is doing, so a backlog
 * rests as long as each bounded pass took before the next: it uses at most
 * about half of one core, and a pass that found nothing to do adds no wait.
 */
export function restAfterPass(passStartedAt: number): number {
  return Math.min(Math.max(0, performance.now() - passStartedAt), MAX_REST_MS);
}

export function rest(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

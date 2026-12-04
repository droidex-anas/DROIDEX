/**
 * Primary send commit: wait for the git baseline, validate and pin first, then
 * echo, clear, and send. An aborted send must not leave a false bubble or lose
 * the composer's contents. Child sends keep the same commit order in
 * `commitChildPromptAfterBaseline`.
 */
export async function commitPrimaryPromptAfterBaseline({
  waitForBaseline,
  canCommit,
  pin,
  appendTranscript,
  resetComposer,
  sendCommand,
}: {
  waitForBaseline: () => Promise<void>;
  canCommit: () => boolean;
  // Pins owned prompt objects; false aborts the send.
  pin: () => Promise<boolean>;
  appendTranscript: () => void;
  resetComposer: () => void;
  sendCommand: () => void;
}): Promise<boolean> {
  await waitForBaseline();
  if (!canCommit()) return false;
  if (!(await pin())) return false;
  if (!canCommit()) return false;
  appendTranscript();
  resetComposer();
  sendCommand();
  return true;
}

// Running a Figma import outside its card: whether Figma is connected, the one
// progress toast imports share once their card has closed, and what a placed
// frame reports.

import { secretVault } from '../../lib/secrets';
import { dismissToast, pushToast, toast } from '../../lib/toast';
import { errorCode, failureMessage, placeFigmaFrame, type PasteBoard } from './useBoardPaste';

// Imports running without their card share one progress toast, which goes when the last ends.
let backgroundImports = 0;
let backgroundToast = 0;

/** Whether the secrets vault holds a Figma token that has not been refused. */
export async function figmaConnected(): Promise<boolean> {
  const saved = (await secretVault()?.list()) ?? [];
  return saved.some(
    (secret) =>
      secret.service === 'figma' && secret.status !== 'invalid' && secret.status !== 'expired',
  );
}

export function sendToBackground() {
  if (backgroundImports === 0) backgroundToast = pushToast('Importing from Figma…', 'info', 0);
  backgroundImports += 1;
}

export function endInBackground() {
  backgroundImports -= 1;
  if (backgroundImports === 0) dismissToast(backgroundToast);
}

/** Says what landed, and names the fonts neither Google Fonts nor this computer had. */
export function reportPlaced(placed: Awaited<ReturnType<typeof placeFigmaFrame>>) {
  if (!placed) return;
  toast.success(`Imported “${placed.frame.name}” from Figma.`);
  const missing = placed.missingFonts.filter((family) => !installedFont(family));
  if (missing.length > 0)
    toast.info(
      `Couldn’t get these fonts from Google Fonts or this computer, so they’re set in a fallback font: ${missing.join(', ')}.`,
    );
}

/**
 * A frame link pasted on the board while Figma is connected imports with no
 * card, under the shared progress toast. Resolves false, having imported
 * nothing, when the token is missing or refused, so the card can ask for one.
 */
export async function importPastedLink(link: string, board: PasteBoard): Promise<boolean> {
  sendToBackground();
  try {
    reportPlaced(await placeFigmaFrame(link, board));
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === 'missing_token' || code === 'unauthorized') return false;
    toast.error(`Couldn’t import from Figma. ${failureMessage(error)}`);
    return true;
  } finally {
    endInBackground();
  }
}

/** Whether this computer has the family: a sample set in it measures unlike both generic fonts. */
function installedFont(family: string): boolean {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return false;
  const width = (font: string) => {
    context.font = `40px ${font}`;
    return context.measureText('mmmmmmmmmmlli10WQ').width;
  };
  return ['monospace', 'serif'].some(
    (generic) => width(`"${family}", ${generic}`) !== width(generic),
  );
}

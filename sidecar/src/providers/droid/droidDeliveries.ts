import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { droidexUserDataDir } from '../../droidexPaths.js';
import {
  reconcileDeliveryFromJsonl,
  type DeliveryReconciliation,
} from '../../sessionAutomationDelivery.js';

// DROIDEX's own record of the prompts Bot hands to a Droid chat, one file per
// chat. Droid's session file cannot be that record: Droid saves a prompt some
// time after it takes one, so after a crash a missing row would not prove the
// prompt never arrived. The lines have the shapes of a provider transcript's,
// without the prompt's text, so one reader settles both.

function deliveriesPath(appSessionId: string): string {
  return join(
    droidexUserDataDir(),
    'droid-deliveries',
    `${encodeURIComponent(appSessionId)}.jsonl`,
  );
}

/** Saved before Droid gets the prompt: from here on it may have it. */
export function recordDroidPrompt(appSessionId: string, deliveryId: string): Promise<void> {
  return append(appSessionId, { type: 'message', deliveryId, message: { role: 'user' } });
}

export function recordDroidAcceptance(appSessionId: string, deliveryId: string): Promise<void> {
  return append(appSessionId, { type: 'delivery_accepted', deliveryId });
}

/** A chat with no record was never handed a tracked prompt. */
export async function reconcileDroidDelivery(
  appSessionId: string,
  deliveryId: string,
): Promise<DeliveryReconciliation> {
  try {
    const stored = await readFile(deliveriesPath(appSessionId), 'utf8');
    return reconcileDeliveryFromJsonl(stored, deliveryId);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-delivered' : 'unknown';
  }
}

async function append(appSessionId: string, line: object): Promise<void> {
  const path = deliveriesPath(appSessionId);
  await mkdir(dirname(path), { recursive: true });
  const stamped = { ...line, timestamp: new Date().toISOString() };
  await appendFile(path, `${JSON.stringify(stamped)}\n`, { flush: true });
}

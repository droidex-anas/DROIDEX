import { randomUUID } from 'node:crypto';
import type { TranscriptEvent } from '@droidex/protocol';

// A Bot answer to its child's question travels as an ordinary delivery whose
// id says so. The row it lands on then reads "answered by the bot" live and
// after replay, from the id the transcript already stores for reconciliation.

const PREFIX = 'bot-answer-';

/** A delivery id for Bot's answer, from the Home generation that wrote it. */
export function botAnswerDeliveryId(homeGeneration: number): string {
  return `${PREFIX}${String(homeGeneration)}-${randomUUID()}`;
}

/** The `answeredBy` a user row carries when its delivery was Bot's answer. */
export function answeredByOf(deliveryId: string | undefined): Pick<TranscriptEvent, 'answeredBy'> {
  const generation = deliveryId?.startsWith(PREFIX)
    ? Number(deliveryId.slice(PREFIX.length).split('-', 1)[0])
    : Number.NaN;
  return Number.isSafeInteger(generation) && generation >= 0
    ? { answeredBy: { kind: 'bot', homeGeneration: generation } }
    : {};
}

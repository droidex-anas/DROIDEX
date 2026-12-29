import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import { appendSessionNotice } from './sessionNotices.js';
import { errMsg } from './errors.js';
import { isBotSummary } from './ownedSession.js';
import { recordDroidAcceptance, recordDroidPrompt } from './providers/droid/droidDeliveries.js';

// Native providers store the full transcript; Droid stores only app notices
// and Bot's deliveries, separately from its harness-owned session file.
export interface TimelineTranscript {
  /** The file it writes, which the history index learns of when the session closes. */
  readonly path: string;
  appendPrompt(text: string, steered?: boolean, deliveryId?: string): Promise<void>;
  appendDeliveryAccepted?(deliveryId: string): Promise<void>;
  append(event: TranscriptEvent): void | Promise<void>;
  flush(): Promise<void>;
  // Every line queued so far is on disk; the message still streaming stays open.
  written(): Promise<void>;
  /** The message still streaming, which no stored line holds yet. */
  openEvents(): readonly TranscriptEvent[];
  // The stored file once every line queued before the call is written.
  read(): Promise<string>;
  appendOutsideTurns?(isIdle: () => boolean): Promise<boolean>;
}

export class TimelineTranscripts {
  private readonly byId = new Map<string, TimelineTranscript>();

  constructor(private readonly summary: (appSessionId: string) => SessionSummary | undefined) {}

  use(appSessionId: string, transcript: TimelineTranscript): void {
    this.byId.set(appSessionId, transcript);
  }

  // A failed final write keeps the writer owned and reaches the caller.
  async release(appSessionId: string): Promise<void> {
    const transcript = this.byId.get(appSessionId);
    if (!transcript) return;
    await transcript.flush();
    if (this.byId.get(appSessionId) === transcript) this.byId.delete(appSessionId);
  }

  path(appSessionId: string): string | undefined {
    return this.byId.get(appSessionId)?.path;
  }

  /** Whether a tracked prompt can be saved before it is sent. Ordinary Droid chats keep no such record. */
  canRecordDelivery(appSessionId: string): boolean {
    return this.byId.has(appSessionId) || this.isDroidBotChat(appSessionId);
  }

  private isDroidBotChat(appSessionId: string): boolean {
    const summary = this.summary(appSessionId);
    return summary?.provider === 'droid' && isBotSummary(summary);
  }

  recordPrompt(
    appSessionId: string,
    prompt: string,
    steered = false,
    deliveryId?: string,
  ): void | Promise<void> {
    const transcript = this.byId.get(appSessionId);
    if (transcript) return transcript.appendPrompt(prompt, steered, deliveryId);
    if (deliveryId && this.isDroidBotChat(appSessionId))
      return recordDroidPrompt(appSessionId, deliveryId);
  }

  recordDeliveryAccepted(appSessionId: string, deliveryId: string): void | Promise<void> {
    const transcript = this.byId.get(appSessionId);
    if (transcript) return transcript.appendDeliveryAccepted?.(deliveryId);
    if (this.isDroidBotChat(appSessionId)) return recordDroidAcceptance(appSessionId, deliveryId);
  }

  // After coalescing, so one stored block is one settled run of output. A write
  // failure is reported and never blocks the live event.
  append(event: TranscriptEvent, onError: (message: string) => void): void {
    const transcript = this.byId.get(event.appSessionId);
    try {
      if (transcript) {
        const writing = transcript.append(event);
        if (writing)
          void writing.catch((error: unknown) => {
            if (this.byId.get(event.appSessionId) === transcript) onError(errMsg(error));
          });
      } else if (
        event.role === 'primary' &&
        (event.modelSwitch || event.errorKind === 'usage_limit')
      ) {
        const summary = this.summary(event.appSessionId);
        if (summary?.provider === 'droid')
          appendSessionNotice(summary.providerSessionId ?? event.appSessionId, event);
      }
    } catch (error) {
      onError(errMsg(error));
    }
  }

  async flush(appSessionId: string): Promise<void> {
    await this.byId.get(appSessionId)?.flush();
  }

  /** The same promise until another line is queued or another writer takes over. */
  written(appSessionId: string): Promise<void> | undefined {
    return this.byId.get(appSessionId)?.written();
  }

  openEvents(appSessionId: string): readonly TranscriptEvent[] {
    return this.byId.get(appSessionId)?.openEvents() ?? [];
  }

  // Undefined when no writer holds the session.
  appendOutsideTurns(appSessionId: string, isIdle: () => boolean): Promise<boolean> | undefined {
    return this.byId.get(appSessionId)?.appendOutsideTurns?.(isIdle);
  }

  // Undefined when no writer holds the session, whose file is then complete.
  read(appSessionId: string): Promise<string> | undefined {
    return this.byId.get(appSessionId)?.read();
  }
}

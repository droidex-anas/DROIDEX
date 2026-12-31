import { isAutonomy, isReasoningEffort, nonBlankOrNull, trimmedOrNull } from './automationInput.js';
import type {
  AutomationAutonomy,
  AutomationReasoningEffort,
  AutomationTarget,
} from '@droidex/protocol';

export interface AutomationSessionContext {
  cwd: string | null;
  modelId: string | null;
  reasoningEffort: AutomationReasoningEffort | null;
  autonomy: AutomationAutonomy;
  /** The teammate whose chat it is. */
  teammateId?: string | undefined;
}

/** Who does what a chat asks for: a teammate's own chat means that teammate. */
export function targetFromChat(
  target: AutomationTarget | undefined,
  context: AutomationSessionContext | null,
): AutomationTarget {
  if (target?.kind === 'existing-session') return target;
  const teammateId = target?.teammateId ?? context?.teammateId;
  return { kind: 'new-session', ...(teammateId ? { teammateId } : {}) };
}

interface ObservedSession {
  appSessionId: string;
  cwd?: string | null;
  modelId?: string | null;
  reasoningEffort?: unknown;
  autonomy?: unknown;
}

const MAX_SESSIONS = 100;

/**
 * The settings a proposal inherits from the chat that asked for it, observed
 * from bridge events. Bounded so long-lived sidecars cannot grow unbounded;
 * eviction is safe because SessionManager remains the authoritative source.
 */
export class SessionContextCache {
  private readonly contexts = new Map<string, AutomationSessionContext>();

  /** Merges a session update, keeping fields the event did not report. */
  observe(session: ObservedSession): void {
    const previous = this.contexts.get(session.appSessionId);
    const next: AutomationSessionContext = {
      cwd: 'cwd' in session ? nonBlankOrNull(session.cwd) : (previous?.cwd ?? null),
      modelId: 'modelId' in session ? trimmedOrNull(session.modelId) : (previous?.modelId ?? null),
      reasoningEffort:
        'reasoningEffort' in session
          ? isReasoningEffort(session.reasoningEffort)
            ? session.reasoningEffort
            : null
          : (previous?.reasoningEffort ?? null),
      autonomy: isAutonomy(session.autonomy) ? session.autonomy : (previous?.autonomy ?? 'low'),
    };
    this.contexts.delete(session.appSessionId);
    this.contexts.set(session.appSessionId, next);
    while (this.contexts.size > MAX_SESSIONS) {
      const oldest = this.contexts.keys().next().value;
      if (typeof oldest !== 'string') break;
      this.contexts.delete(oldest);
    }
  }

  get(appSessionId: string): AutomationSessionContext | undefined {
    return this.contexts.get(appSessionId);
  }

  clear(): void {
    this.contexts.clear();
  }
}

/**
 * SessionManager is authoritative when it can still answer for a session; the
 * observed event fields stand in once it no longer knows it.
 */
export function mergeSessionContext(
  observed: AutomationSessionContext | undefined,
  resolved: AutomationSessionContext | null,
): AutomationSessionContext | null {
  return resolved ?? observed ?? null;
}

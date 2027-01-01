import type {
  Automation,
  AutomationRun,
  AutomationProposal,
  AutomationSessionOrigin,
} from '@droidex/protocol';
import type { TurnReport } from '../PrimaryTurnState.js';

export type AutomationDeliveryReceipt =
  /** `turn` is the one that took it. */
  | { status: 'accepted'; settled: Promise<void>; turn?: TurnReport }
  // `target` clears when that conversation frees up; `capacity` is global and
  // clears when any scheduled runtime slot is released.
  | { status: 'busy'; retryOn: 'target' | 'capacity' }
  // The caller's isCurrent turned false before any turn was dispatched.
  | { status: 'cancelled' }
  | { status: 'unavailable'; error: string }
  // The runtime may have taken the prompt without saying so; sending it again could repeat it.
  | { status: 'unknown'; error: string };

export interface AutomationStore {
  version: 1 | 2;
  permissionSemanticsRevision: 1;
  automations: Automation[];
  runs: AutomationRun[];
  proposals: AutomationProposal[];
  /** Which run started a chat, for the chats an automation started. */
  sessionOrigins: Partial<Record<string, AutomationSessionOrigin>>;
}

import type { Automation } from '@droidex/protocol';

export interface AutomationLookup {
  isRunSession: (appSessionId: string) => Promise<boolean>;
  all: () => Promise<Automation[]>;
  removeTeammate: (teammateId: string) => Promise<void>;
}

let lookup: AutomationLookup | null = null;

export function configureAutomationLookup(next: AutomationLookup): void {
  lookup = next;
}

export async function isUnattendedAutomationSession(
  appSessionId: string | undefined,
): Promise<boolean> {
  if (!appSessionId || !lookup) return false;
  try {
    return await lookup.isRunSession(appSessionId);
  } catch {
    // If automation state cannot be loaded, do not grant mutation permissions
    // or attach automation tools to a session whose origin is unknown.
    return true;
  }
}

/** None while automations are not loaded, which is until the first one is made. */
export const knownAutomations = async (): Promise<Automation[]> => (await lookup?.all()) ?? [];

export const removeTeammateAutomations = async (teammateId: string): Promise<void> => {
  await lookup?.removeTeammate(teammateId);
};

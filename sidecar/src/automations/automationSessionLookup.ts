export type AutomationSessionLookup = (appSessionId: string) => Promise<boolean>;

let lookup: AutomationSessionLookup | null = null;

export function configureAutomationSessionLookup(next: AutomationSessionLookup): void {
  lookup = next;
}

export async function isUnattendedAutomationSession(
  appSessionId: string | undefined,
): Promise<boolean> {
  if (!appSessionId || !lookup) return false;
  try {
    return await lookup(appSessionId);
  } catch {
    // If automation state cannot be loaded, do not grant mutation permissions
    // or attach automation tools to a session whose origin is unknown.
    return true;
  }
}

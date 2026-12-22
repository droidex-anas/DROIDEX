/**
 * What agents may do in one Mac app. `ask` waits for the user's OK each time;
 * every later level includes the ones before it.
 */
export const COMPUTER_USE_LEVELS = ['ask', 'read', 'click', 'full'] as const;
export type ComputerUseLevel = (typeof COMPUTER_USE_LEVELS)[number];

export interface ComputerUseApp {
  bundleId: string;
  name: string;
  level: ComputerUseLevel;
}

export type ComputerUseCommand =
  | { type: 'computerUse.list' }
  | { type: 'computerUse.setLevel'; app: ComputerUseApp };

/** `running` are open apps with no level of their own yet. */
export interface ComputerUseAppsEvent {
  type: 'computerUse.apps';
  apps: ComputerUseApp[];
  running: { bundleId: string; name: string }[];
}

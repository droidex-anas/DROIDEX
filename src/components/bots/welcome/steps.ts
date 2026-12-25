export const STEPS = ['meet', 'team', 'thinks', 'yours'] as const;

export type WelcomeStep = (typeof STEPS)[number];

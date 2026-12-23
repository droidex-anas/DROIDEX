export const STEPS = ['meet', 'team', 'thinks', 'place', 'yours'] as const;

export type WelcomeStep = (typeof STEPS)[number];

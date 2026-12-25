/** The apps a bot can show a mark for. */
export type BotApp = 'github' | 'linear' | 'sentry' | 'figma' | 'vercel';

export const APP_NAMES: Record<BotApp, string> = {
  github: 'GitHub',
  linear: 'Linear',
  sentry: 'Sentry',
  figma: 'Figma',
  vercel: 'Vercel',
};

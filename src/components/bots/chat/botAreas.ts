// What your bot can look after. You pick as many as you like; each brings the
// app it needs and a line the bot says when you turn it on.

import {
  Book,
  Bug,
  GitPullRequest,
  ListTodo,
  Box,
  Palette,
  type IconComponent,
} from '@droidex/icons';
import type { BotApp } from './types';

export const BOT_AREAS = [
  {
    id: 'reviews',
    label: 'Pull requests',
    icon: GitPullRequest,
    app: 'github',
    line: "I'll read every pull request and tell you which ones need you.",
  },
  {
    id: 'releases',
    label: 'Releases',
    icon: Box,
    app: 'github',
    line: "I'll keep the next release ready, and hold it for your yes.",
  },
  {
    id: 'crashes',
    label: 'Crashes',
    icon: Bug,
    app: 'sentry',
    line: "I'll sort new crashes and only bring you the real ones.",
  },
  {
    id: 'issues',
    label: 'Issues',
    icon: ListTodo,
    app: 'linear',
    line: "I'll keep your issues tidy and tell you what comes next.",
  },
  {
    id: 'design',
    label: 'Design',
    icon: Palette,
    app: 'figma',
    line: "Send me a brief and I'll come back with options.",
  },
  {
    id: 'docs',
    label: 'Docs',
    icon: Book,
    app: 'github',
    line: "I'll keep the guides in step with what you ship.",
  },
] as const satisfies readonly {
  id: string;
  label: string;
  icon: IconComponent;
  app: BotApp;
  line: string;
}[];

export type BotArea = (typeof BOT_AREAS)[number]['id'];

/** The apps a set of areas needs, each once. */
export function appsFor(areas: readonly BotArea[]): BotApp[] {
  return [...new Set(BOT_AREAS.filter(({ id }) => areas.includes(id)).map(({ app }) => app))];
}

// Bots with one job each, as on the DROIDEX site: for showing how the set looks
// once there can be more than one.

import type { BotLook, ProviderKind } from '@droidex/protocol';
import { CURATED_LOOKS } from '../chat/curatedLooks';
import type { BotApp } from '../chat/types';

interface SampleBot {
  id: string;
  name: string;
  look: BotLook;
  /** What it does, in a sentence. */
  job: string;
  apps: BotApp[];
  agents: ProviderKind[];
}

export const SAMPLE_BOTS: SampleBot[] = [
  {
    id: 'release',
    name: 'Release Bot',
    look: CURATED_LOOKS[6],
    job: 'Drafts the changelog, gets the builds signed, and holds the notes for your yes.',
    apps: ['github', 'vercel'],
    agents: ['droid', 'codex'],
  },
  {
    id: 'review',
    name: 'Review Bot',
    look: CURATED_LOOKS[8],
    job: 'Reads every new PR, runs the checks you care about, and drafts comments in your voice.',
    apps: ['github'],
    agents: ['claude', 'codex'],
  },
  {
    id: 'triage',
    name: 'Triage Bot',
    look: CURATED_LOOKS[3],
    job: 'Sorts new crash reports, files the real ones with a repro, and closes the noise.',
    apps: ['sentry', 'linear'],
    agents: ['droid', 'codex'],
  },
  {
    id: 'design',
    name: 'Design Bot',
    look: CURATED_LOOKS[4],
    job: 'Turns a brief into options on the Canvas and keeps them in step with Figma.',
    apps: ['figma'],
    agents: ['claude', 'opencode'],
  },
  {
    id: 'docs',
    name: 'Docs Bot',
    look: CURATED_LOOKS[1],
    job: 'Keeps the guides in step with what shipped, and opens a PR when they drift.',
    apps: ['github'],
    agents: ['opencode', 'claude'],
  },
];

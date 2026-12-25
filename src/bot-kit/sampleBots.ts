// What the kit shows its cards with: bots with one job each, as on the
// DROIDEX site, and a plan to hand out.

import type { BotLook, ProviderKind } from '@droidex/protocol';
import { CURATED_LOOKS } from '../components/bots/chat/curatedLooks';
import type { BotApp } from '../components/bots/kit/botApps';
import type { AgentOption, DelegationJob } from '../components/bots/kit/contract';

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

export const SAMPLE_AGENTS: AgentOption[] = [
  {
    provider: 'claude',
    models: [
      { id: 'sonnet', name: 'Sonnet 5.6', efforts: ['low', 'medium', 'high'] },
      { id: 'opus', name: 'Opus 5.6', efforts: ['low', 'medium', 'high', 'max'] },
    ],
  },
  {
    provider: 'codex',
    models: [
      { id: 'sol', name: 'GPT-6.2 Sol', efforts: ['low', 'medium', 'high', 'xhigh'] },
      { id: 'astra', name: 'GPT-6 Astra', efforts: ['medium', 'high', 'xhigh'] },
    ],
  },
  { provider: 'droid', models: [{ id: 'core', name: 'Droid Core', efforts: ['low', 'high'] }] },
  {
    provider: 'opencode',
    models: [{ id: 'kimi', name: 'Kimi K3', efforts: ['low', 'medium', 'high'] }],
  },
  { provider: 'devin', models: [{ id: 'swe', name: 'SWE-1.6', efforts: ['medium', 'high'] }] },
];

export const SAMPLE_PLAN: DelegationJob[] = [
  {
    id: 'login-find',
    title: 'Find why they fail',
    why: 'Reading 40 runs is quick work, so a light model is enough. It only reads.',
    role: 'reader',
    provider: 'claude',
    modelId: 'sonnet',
    effort: 'medium',
    autonomy: 'off',
    included: true,
  },
  {
    id: 'login-fix',
    title: 'Fix the token clock',
    why: 'Timing bugs hide well. I picked high reasoning so it checks every caller first.',
    role: 'writer',
    provider: 'codex',
    modelId: 'sol',
    effort: 'high',
    autonomy: 'low',
    included: true,
  },
];

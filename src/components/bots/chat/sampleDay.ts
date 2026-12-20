// A lived-in day for reviewing the design, after Carbon Boss's Release Bot
// frame: a morning brief, a release in flight, your reply, and the bot waiting
// on your go-ahead to publish.

import type { BotChatState } from './chatStore';
import type { MeetingFacts } from './botScript';
import type { ActivityEntry, BotFile, ChatItem } from './types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export type SampleDay = Pick<
  BotChatState,
  'items' | 'activity' | 'files' | 'connected' | 'chips' | 'readAt'
> & { facts: MeetingFacts };

export function sampleDay(now: number): SampleDay {
  const morning = now - 3 * HOUR;
  const later = now - 40 * MINUTE;
  const yesterday = now - 26 * HOUR;
  const at = (start: number, minutes: number) => start + minutes * MINUTE;

  const items: ChatItem[] = [
    {
      id: 'sample-brief',
      at: morning,
      kind: 'text',
      from: 'bot',
      text: 'Morning. 1.7.16 went out overnight and crash-free sessions are at 99.6%.',
    },
    {
      id: 'sample-started',
      at: at(morning, 0.2),
      kind: 'text',
      from: 'bot',
      text: 'I started 1.7.17 from main. Here is where it stands:',
    },
    {
      id: 'sample-checklist',
      at: at(morning, 0.3),
      kind: 'checklist',
      lines: [
        { label: 'Changelog', detail: 'drafted from 9 merged PRs', state: 'done' },
        { label: 'macOS build', detail: 'signed and notarized', state: 'done' },
        { label: 'Windows build', detail: 'waiting on the signing cert', state: 'waiting' },
      ],
    },
    {
      id: 'sample-reply',
      at: at(morning, 4),
      kind: 'text',
      from: 'you',
      text: 'Nice. Ship Windows as soon as the cert lands, and hold the notes for me.',
      tapbacks: [{ from: 'bot', tapback: '👍' }],
    },
    {
      id: 'sample-asked',
      at: at(morning, 5),
      kind: 'text',
      from: 'bot',
      text: 'Will do. I asked Benji to renew the cert.',
    },
    {
      id: 'sample-ready',
      at: later,
      kind: 'text',
      from: 'bot',
      text: 'The cert is in and both builds are signed. The notes are ready for you:',
    },
    {
      id: 'sample-notes',
      at: at(later, 0.1),
      kind: 'file',
      name: 'DROIDEX 1.7.17 release notes.md',
      meta: 'Draft · 9 changes',
    },
    {
      id: 'sample-publish',
      at: at(later, 0.2),
      kind: 'choice',
      prompt: 'Want me to publish?',
      options: ['Yes, publish it', 'Change the notes first', 'Not yet'],
      picked: null,
    },
  ];

  const activity: ActivityEntry[] = [
    {
      id: 'sample-a1',
      at: yesterday,
      title: 'Shipped 1.7.16',
      detail: 'macOS and Windows, notes published',
      state: 'done',
      app: 'github',
    },
    {
      id: 'sample-a2',
      at: at(yesterday, 40),
      title: 'Triaged 4 Sentry issues',
      detail: 'One real, filed as #655',
      state: 'done',
      app: 'sentry',
    },
    {
      id: 'sample-a3',
      at: morning,
      title: 'Started 1.7.17',
      detail: 'Changelog drafted from 9 merged PRs',
      state: 'done',
      app: 'github',
      itemId: 'sample-checklist',
    },
    {
      id: 'sample-a4',
      at: at(morning, 5),
      title: 'Asked Benji to renew the cert',
      detail: 'Windows signing',
      state: 'done',
      itemId: 'sample-asked',
    },
    {
      id: 'sample-a5',
      at: later,
      title: 'Release notes for 1.7.17',
      detail: 'Waiting on your go-ahead to publish',
      state: 'needs_you',
      app: 'github',
      itemId: 'sample-publish',
    },
  ];

  const files: BotFile[] = [
    {
      id: 'sample-f1',
      at: at(yesterday, 45),
      name: 'Crash report, Dec 19.md',
      meta: 'Summary · 2 pages',
    },
    {
      id: 'sample-f2',
      at: later,
      name: 'DROIDEX 1.7.17 release notes.md',
      meta: 'Draft · 9 changes',
      itemId: 'sample-notes',
    },
  ];

  return {
    facts: { stage: 'ready', step: null, nameMode: false },
    items,
    activity,
    files,
    connected: ['github', 'sentry', 'linear'],
    chips: [],
    readAt: at(morning, 4.5),
  };
}

// What you can do from the cards in the chat. Each changes its card at once,
// then lets the script carry on from there.

import type { BotBrowser } from '../kit/contract';
import {
  botChatSnapshot,
  changeItem,
  halt,
  hold,
  resume,
  sendBotEvent,
  setMemory,
  setPanel,
} from './chatStore';
import type { ChatItem, ItemOf } from './types';

function change<K extends ChatItem['kind']>(
  id: string,
  kind: K,
  update: (item: ItemOf<K>) => ItemOf<K>,
): void {
  changeItem(id, (item) => (item.kind === kind ? update(item as ItemOf<K>) : item));
}

/** Stopping the last agent ends the work, so nothing it would have done follows. */
export function stopAgent(item: ItemOf<'team'>, chat: string): void {
  const agents = item.agents.map((agent) =>
    agent.chat === chat ? { ...agent, state: 'stopped' as const } : agent,
  );
  change(item.id, 'team', (team) => ({ ...team, agents }));
  if (agents.some((agent) => agent.state === 'running' || agent.state === 'starting')) return;
  halt();
  sendBotEvent({ type: 'all-stopped' });
}

export function mergePullRequest({ id, pr }: ItemOf<'pull-request'>): void {
  change(id, 'pull-request', (item) => ({ ...item, merging: true }));
  sendBotEvent({ type: 'merging', pr: pr.number });
}

/** One note a line, so a card can keep several. */
export function saveMemory(id: string, text: string): void {
  change(id, 'memory', (item) => ({ ...item, text, saved: true }));
  setMemory([...botChatSnapshot().memory, ...text.split('\n')]);
}

export function undoMemory(item: ItemOf<'memory'>): void {
  change(item.id, 'memory', (memory) => ({ ...memory, saved: false }));
  const undone = item.text.split('\n');
  setMemory(botChatSnapshot().memory.filter((note) => !undone.includes(note)));
}

/** Taking over pauses the bot where it stands; handing back lets it go on. */
export function takeOver(item: ItemOf<'browser'>): void {
  setControl(item.id, 'you');
  hold();
}

export function handBack(item: ItemOf<'browser'>): void {
  setControl(item.id, 'bot');
  resume();
  if (item.browser.mood === 'needs_you') sendBotEvent({ type: 'handed-back' });
}

function setControl(id: string, control: BotBrowser['control']): void {
  change(id, 'browser', (item) => ({ ...item, browser: { ...item.browser, control } }));
}

/** Opens the browser beside the chat, or puts it back in the chat when it is already there. */
export function toggleBrowserBeside(): void {
  const { panel } = botChatSnapshot();
  const beside = panel.open && panel.view === 'browser';
  setPanel({ open: !beside, view: 'browser' });
}

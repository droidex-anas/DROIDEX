// What you can do from the cards in the chat. Each changes its card at once,
// then lets the script carry on from there.

import type { BotBrowser, DelegationJob } from '../kit/contract';
import {
  botChatSnapshot,
  changeItem,
  halt,
  hold,
  releaseMood,
  resume,
  saveInstructions,
  removeItem,
  sendBotEvent,
  sendText,
  setPanel,
} from './chatStore';
import type { ChatItem, ItemOf } from './types';
import type { TaskSuggestion } from '../kit/SuggestionsCard';
import { asChild } from './workFlows';

function change<K extends ChatItem['kind']>(
  id: string,
  kind: K,
  update: (item: ItemOf<K>) => ItemOf<K>,
): void {
  changeItem(id, (item) => (item.kind === kind ? update(item as ItemOf<K>) : item));
}

export function changeJob(id: string, job: DelegationJob): void {
  change(id, 'plan', (item) => ({
    ...item,
    jobs: item.jobs.map((other) => (other.id === job.id ? job : other)),
  }));
}

/** The plan turns into the agents it started, where it stands. */
export function startPlan(item: ItemOf<'plan'>): void {
  const jobs = item.jobs.filter((job) => job.included);
  changeItem(item.id, ({ id, at }) => ({ id, at, kind: 'team', agents: jobs.map(asChild) }));
  sendBotEvent({ type: 'plan-started', jobs });
}

export function declinePlan(id: string): void {
  change(id, 'plan', (plan) => ({ ...plan, state: 'declined' }));
  releaseMood();
  sendBotEvent({ type: 'plan-declined' });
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

export function mergePullRequest(id: string): void {
  change(id, 'pull-request', (item) => ({ ...item, merging: true }));
  sendBotEvent({ type: 'merging' });
}

export function saveMemory(id: string, text: string): void {
  change(id, 'memory', (item) => ({ ...item, text, saved: true }));
  saveInstructions(`${botChatSnapshot().instructions}\n${text}`.trim());
}

export function undoMemory(item: ItemOf<'memory'>): void {
  change(item.id, 'memory', (memory) => ({ ...memory, saved: false }));
  const lines = botChatSnapshot().instructions.split('\n');
  const at = lines.lastIndexOf(item.text);
  if (at !== -1) saveInstructions(lines.toSpliced(at, 1).join('\n'));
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

/** Picking a suggestion sends it as your text, and it leaves the list. */
export function pickSuggestion(item: ItemOf<'suggestions'>, suggestion: TaskSuggestion): void {
  dropSuggestion(item, suggestion.id);
  sendText(suggestion.text);
}

export function dropSuggestion(item: ItemOf<'suggestions'>, id: string): void {
  const suggestions = item.suggestions.filter((other) => other.id !== id);
  if (suggestions.length === 0) removeItem(item.id);
  else change(item.id, 'suggestions', (card) => ({ ...card, suggestions }));
}

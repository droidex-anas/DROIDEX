// The bot's first texts, as someone new on the team: who it is, three questions
// one at a time, then who does the work. Pure, like the rest of the script.

import { workspaceName } from '../../../lib/workspaces';
import { AGENT_LABELS, type BotAgent } from '../kit/botAgents';
import type { BotHomeSettings } from '../kit/contract';
import type { Beat } from './botScript';
import { STORIES } from './stories';
import type { Question } from './types';
import { next, say, show } from './workFlows';

/** What the bot knows when it walks in. */
export interface Newcomer {
  name: string;
  workspaces: string[];
  team: readonly BotAgent[];
  home: BotHomeSettings | null;
}

const NO_NAME = 'No name needed';

/** What the bot says to an answer; anything else gets the question's own reply. */
const REPLIES: Partial<Record<string, string>> = {
  [NO_NAME]: 'Works for me.',
  'Something new': 'Good, I like those.',
  'Fixing what’s broken': 'Good. Send me the ugliest one when you’re ready.',
  'Open pull requests': 'Okay. I can chase those all day.',
  'Just the result': 'Short it is.',
  'The result and why': 'Okay, the what and the why.',
  'The whole story': 'Careful, I can talk.',
};

const ask = (asks: Question, prompt: string, ...options: string[]): Beat =>
  show({ kind: 'choice', asks, prompt, options, picked: null });

/** The bot texts first. */
export function introduce({ name }: Newcomer): Beat[] {
  return [
    say(`Hi, I’m ${name}. You tell me what you want, and I get your agents on it.`),
    say('Three quick questions first. Or text me a job and we’ll skip them.'),
    ask('name', 'What should I call you?', 'Boss', NO_NAME),
  ];
}

/** An order or a question is something to deal with now, not an answer to the bot's own question. */
const ORDER =
  /^(?:(?:please|can you|could you|let[’']s) )?(?:add|build|change|check|clean up|create|delete|find|fix|implement|investigate|look into|merge|move|refactor|remove|rename|review|ship|try|update|upgrade|write)\b/i;

export function isAnswer(text: string): boolean {
  return !ORDER.test(text) && !text.endsWith('?');
}

/** "Call me Sam." is Sam. */
function nameIn(text: string): string {
  return text
    .replace(/^(?:hi,? )?(?:i[’']m|i am|it[’']s|call me|my name is) /i, '')
    .replace(/\.$/, '');
}

/** One of the bot's own answers goes on mid-sentence; your words stay as you wrote them. */
const inNote = (answer: string) =>
  Object.hasOwn(REPLIES, answer) ? answer.charAt(0).toLowerCase() + answer.slice(1) : answer;

/** With several projects, or none, there is no one project to ask about. */
const onlyProject = (workspaces: string[]) =>
  workspaces.length === 1 ? workspaceName(workspaces[0]) : null;

/** What the bot writes down from an answer, if there is anything to keep. */
export function noteOn(question: Question, answer: string, workspaces: string[]): string | null {
  switch (question) {
    case 'name':
      return answer === NO_NAME ? null : `You go by ${nameIn(answer)}.`;
    case 'focus': {
      const project = onlyProject(workspaces);
      return `${project ? `First in ${project}` : 'Working on'}: ${inNote(answer)}`;
    }
    case 'updates':
      return `How you like updates: ${inNote(answer)}`;
  }
}

/** The bot takes your answer and asks the next thing, or gets to the work. */
export function hear(
  question: Question,
  answer: string,
  newcomer: Newcomer,
  memory: string[],
): Beat[] {
  const reply = Object.hasOwn(REPLIES, answer) ? REPLIES[answer] : undefined;
  switch (question) {
    case 'name': {
      const project = onlyProject(newcomer.workspaces);
      return [
        say(reply ?? `Nice to meet you, ${nameIn(answer)}.`),
        ask(
          'focus',
          project ? `What should come first in ${project}?` : 'What are you working on right now?',
          'Something new',
          'Fixing what’s broken',
          'Open pull requests',
        ),
      ];
    }
    case 'focus':
      return [
        say(reply ?? 'Got it.'),
        ask(
          'updates',
          'Last one. When I text you about work, how much do you want to hear?',
          'Just the result',
          'The result and why',
          'The whole story',
        ),
      ];
    case 'updates':
      return [
        say(reply ?? 'Okay, I’ll do it like that.'),
        show({ kind: 'memory', text: memory.join('\n'), saved: true }),
        say(teamText(newcomer.team)),
        say(homeText(newcomer.home)),
        say('So, what’s first? Pick one of these or text me your own.'),
        next(...STORIES.map((story) => story.ask)),
      ];
  }
}

const LIST = new Intl.ListFormat('en-GB');

function teamText(team: readonly BotAgent[]): string {
  const names = team.map((agent) => AGENT_LABELS[agent]);
  if (names.length === 0)
    return 'None of your agents are signed in yet, so I can’t hand out work. You can sort that out in Customize.';
  if (names.length === 1) return `For now it’s ${names[0]} and me. ${names[0]} writes the code.`;
  return `The team is ${LIST.format(names)}. They write the code, and I keep it moving.`;
}

function homeText(home: BotHomeSettings | null): string {
  return home
    ? `My own thinking runs on ${AGENT_LABELS[home.login.provider]}. You can swap that in Customize whenever you like.`
    : 'I still need Codex, Claude Code or Droid for my own thinking. Sign in to one and I’m set.';
}

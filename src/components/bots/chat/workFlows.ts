// The beats every script is written in, and trying a page in the bot's browser,
// which stops where it needs you and goes on from your answer.

import type { BotBrowser } from '../kit/contract';
import type { SamplePageState } from './SamplePage';
import type { Beat } from './botScript';
import type { ChatItem, ItemOf, NewItem } from './types';

export const BROWSE_CHIP = 'Try the new signup page';

export const say = (text: string): Beat => ({
  type: 'say',
  item: { kind: 'text', from: 'bot', text },
});
/** What you might say next, offered above the composer once the bot is done talking. */
export const next = (...chips: string[]): Beat => ({ type: 'chips', chips });
export const show = (item: NewItem): Beat => ({ type: 'say', item });
export const pause = (ms: number): Beat => ({ type: 'pause', ms });

/** Updates the latest item of a kind where it stands, the way live work moves on. */
export function change<K extends ChatItem['kind']>(
  kind: K,
  update: (item: ItemOf<K>) => ItemOf<K>,
): Beat {
  return { type: 'change', kind, update: (item) => update(item as ItemOf<K>) };
}

/** One step in the browser: what it does, how it feels about it, where it points, what shows. */
function browse(
  step: string,
  mood: BotBrowser['mood'],
  cursor: BotBrowser['cursor'],
  page?: SamplePageState,
): Beat[] {
  return [
    change('browser', (item) => ({
      ...item,
      browser: { ...item.browser, steps: [...item.browser.steps, step], mood, cursor },
      page: page ?? item.page,
    })),
    { type: 'mood', mood },
  ];
}

const showPage = (page: SamplePageState): Beat => change('browser', (item) => ({ ...item, page }));

// Places on the sample page, as shares of it.
const EMAIL = { x: 42, y: 42 };
const PASSWORD = { x: 42, y: 58 };
const CUT_OFF_BUTTON = { x: 92, y: 75 };
const BUTTON = { x: 52, y: 75 };

const FORM: SamplePageState = { at: 'form', fixed: false };
const FILLED: SamplePageState = { at: 'filled', fixed: false };
const FIXED: SamplePageState = { at: 'filled', fixed: true };

export const TRY_SIGNUP: Beat[] = [
  say('I’ll sign up like a new person would. You can watch, or take over any time.'),
  show({
    kind: 'browser',
    browser: {
      url: 'https://preview.fernway.test/signup',
      mood: 'thinking',
      steps: ['Opening the page'],
      cursor: null,
      control: 'bot',
    },
    page: { at: 'loading', fixed: false },
  }),
  { type: 'mood', mood: 'thinking' },
  pause(1500),
  showPage(FORM),
  pause(700),
  ...browse('Filling in a test account', 'working', EMAIL),
  pause(1100),
  ...browse('Choosing a password', 'working', PASSWORD, FILLED),
  pause(1400),
  ...browse('The button runs off the page', 'stuck', CUT_OFF_BUTTON),
  pause(2600),
  ...browse('Fixing the button', 'working', CUT_OFF_BUTTON),
  pause(2400),
  ...browse('Creating the account', 'working', BUTTON, FIXED),
  pause(1500),
  ...browse('It wants the code from your email', 'needs_you', null, { at: 'code', fixed: true }),
  say('I need you for one step: the code went to your email.'),
];

/** You typed the code and handed the browser back. */
export const AFTER_HAND_BACK: Beat[] = [
  ...browse('Finishing up', 'working', BUTTON),
  pause(1200),
  ...browse('Signed up', 'done', null, { at: 'welcome', fixed: true }),
  { type: 'react', reaction: { kind: 'hop' } },
  pause(900),
  show({
    kind: 'before-after',
    title: 'The button fits now, and sign-up works',
    before: FILLED,
    after: FIXED,
  }),
  {
    type: 'activity',
    entry: {
      title: 'Tried the new signup page',
      detail: 'Found and fixed one bug',
      state: 'done',
    },
  },
  { type: 'mood', mood: 'done', ms: 5000 },
  next('Does it fit on a phone?'),
];

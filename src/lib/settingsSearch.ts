// Searchable catalog of settings: the names on the pages plus the words people
// actually type ("play sound", "theme", "autonomy"). The settings shell lists what
// matches under its page and opens the page at that setting.

import { PROVIDER_LABELS } from '../features/providers/providerIdentity';
import {
  FINISH_NOTIFICATION_TEST_ACTION,
  FINISH_NOTIFICATION_TOGGLES,
} from './finishNotificationControls';
import { menuBarApi } from './menuBar';
import { SHORTCUT_DEFINITIONS } from './shortcuts';

export type SettingsTab =
  | 'General'
  | 'Setup & updates'
  | 'Personalisation'
  | 'Connections'
  | 'Appearance'
  | 'Notifications'
  | 'Suggestions'
  | 'Configuration'
  | 'Keyboard shortcuts'
  | 'Privacy & diagnostics'
  | 'Computer use'
  | 'MCP servers'
  | 'Skills'
  | 'Passwords & keys'
  | 'DroidProxy'
  | 'Worktrees'
  | 'Archived chats';

interface SettingsSearchEntry {
  /** Settings nav tab to open. */
  tab: SettingsTab;
  /**
   * The title of the row or section on that page, word for word, so the page can
   * scroll to it. The page's own name stands for the whole page.
   */
  label: string;
  /** Extra tokens matched case-insensitively. */
  keywords?: string[];
}

function e(tab: SettingsTab, label: string, keywords: string[] = []): SettingsSearchEntry {
  return { tab, label, keywords };
}

const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  // ── Pages with no more words of their own ────────────────────────────────
  ...(
    [
      'General',
      'Setup & updates',
      'Appearance',
      'Notifications',
      'Suggestions',
      'Configuration',
      'Privacy & diagnostics',
    ] as const
  ).map((tab) => e(tab, tab)),

  e('Personalisation', 'Personalisation', [
    'personalization',
    'preferred name',
    'address',
    'timezone',
    'role',
    'working style',
    'memory',
    'preferences',
    'import memory',
    'harnesses',
    'library',
  ]),
  e('Personalisation', 'Memory upkeep', ['learn', 'finished chats', 'tidy', 'small model']),
  e('Connections', 'Connections', [
    'remote access',
    'phone',
    'pair',
    'authenticator',
    'trusted devices',
    'relay',
    'keep awake',
    'remote control',
    'your pcs',
    'add a pc',
    'connect this pc',
    'computer',
    'worker',
    'server',
    'link',
    'run tests',
  ]),

  // ── Notifications (shared control definitions) ───────────────────────────
  ...FINISH_NOTIFICATION_TOGGLES.map((row) => e('Notifications', row.label, [...row.keywords])),
  e('Notifications', FINISH_NOTIFICATION_TEST_ACTION.label, [
    ...FINISH_NOTIFICATION_TEST_ACTION.keywords,
  ]),

  // ── Suggestions ──────────────────────────────────────────────────────────
  e('Suggestions', 'Prompt predictions', [
    'suggestions',
    'autocomplete',
    'ghost text',
    'next prompt',
    'tab',
    'predict',
  ]),
  e('Suggestions', 'Predictions in Bot’s chat', ['ghost text', 'next message']),
  e('Suggestions', 'Prediction model', ['guess', 'small model']),
  e('Suggestions', 'Learn your habits', ['learned habits', 'writing style']),
  e('Suggestions', 'Suggested tasks', [
    'open tasks',
    'hidden tasks',
    'skipped',
    'repositories',
    'clear suggestion data',
  ]),
  e('Suggestions', 'Find forgotten ideas', ['unfinished', 'daily', 'weekly']),
  e('Suggestions', 'Reading model'),

  // ── Appearance ───────────────────────────────────────────────────────────
  e('Appearance', 'Color scheme', ['light', 'dark', 'system', 'look', 'mode', 'appearance']),
  e('Appearance', 'App icon', ['icon', 'dock', 'light icon', 'dark icon']),
  e('Appearance', 'Logo', ['new chat', 'harness logo', 'wordmark']),
  e('Appearance', 'Background', [
    'new chat',
    'wallpaper',
    'dither',
    'halftone',
    'artwork',
    'upload image',
    'custom image',
    'saved backgrounds',
  ]),
  e('Appearance', 'Theme', [
    'themes',
    'preset theme',
    'palette',
    'preset',
    'custom theme',
    'new theme',
    'import theme',
    'export theme',
    'save as theme',
    'save colors',
    'make your own',
    'custom colors',
  ]),
  e('Appearance', 'Accent', ['color', 'colour', 'accent color']),
  e('Appearance', 'App background', ['background color', 'bg']),
  e('Appearance', 'Text color', ['foreground', 'font color']),
  e('Appearance', 'Panel background', ['surface', 'card']),
  e('Appearance', 'Borders', ['border color', 'divider']),
  e('Appearance', 'UI font', ['font family', 'typeface', 'typography']),
  e('Appearance', 'UI font size', ['font size', 'text size', 'zoom']),
  e('Appearance', 'Chat font size', ['message size', 'text size', 'reading size']),
  e('Appearance', 'Spacing', ['density', 'compact', 'roomy', 'row height', 'icon size', 'zoom']),
  e('Appearance', 'Code font size', ['monospace', 'code size', 'editor font']),
  e('Appearance', 'Contrast', ['high contrast']),
  e('Appearance', 'Translucent sidebar', ['blur', 'frosted', 'glass', 'transparency', 'vibrancy']),

  // ── General ──────────────────────────────────────────────────────────────
  e('General', 'Enter while working', [
    'queue',
    'interrupt',
    'send now',
    'composer',
    'enter key',
    'live enter',
  ]),
  e('General', 'Image paste quality', [
    'paste',
    'jpeg',
    'png',
    'image',
    'drop image',
    'attachment quality',
    'compact image',
  ]),
  e('General', 'Voice', ['voice mode', 'voice picker', 'speak', 'spoken', 'talk']),
  e('General', 'While it works', [
    'narration',
    'commentary',
    'brief',
    'voice narration',
    'acknowledgement',
  ]),
  e('General', 'Diff view', ['unified', 'split', 'side by side', 'diff layout']),
  e('General', 'Diff theme', ['soft', 'focused', 'diff contrast', 'diff colors']),
  ...(menuBarApi()
    ? [
        e('General', 'Menu bar', ['status bar', 'tray', 'mac', 'top bar']),
        e('General', 'DROIDEX in the menu bar', ['tray', 'recent chats', 'new chat', 'status bar']),
        e('General', 'Bot in the menu bar', ['tray', 'drop down', 'status bar']),
        e('General', 'Bot chat size', ['tray', 'height', 'expanded', 'menu bar']),
        e('General', 'Drop down new messages', ['menu bar', 'peek', 'notification', 'focus']),
      ]
    : []),
  e('General', 'Hardware acceleration', [
    'gpu',
    'graphics',
    'rendering',
    'performance',
    'flicker',
    'blank screen',
    'driver',
  ]),
  e('General', 'Compaction model', ['compact', 'summarize', 'compaction']),
  e('General', 'Token limit', ['context limit', 'compaction limit', 'tokens']),
  e('General', 'Per-model token limits', [
    'model override',
    'per model',
    'token override',
    'context per model',
  ]),

  // ── Setup & updates ──────────────────────────────────────────────────────
  e('Setup & updates', 'CLI status', ['droid cli', 'install', 'cli path', 'cli version']),
  e('Setup & updates', 'Keep the CLI up to date', [
    'auto update cli',
    'cli update',
    'silent update',
  ]),
  e('Setup & updates', 'Sign-in', ['login', 'auth', 'account', 'factory', 'signed in']),
  e('Setup & updates', 'Agent CLIs', [
    'connect devin',
    'devin auth login',
    'connect opencode',
    'opencode auth login',
    'claude code',
    'codex',
  ]),
  // Its row is called "New version" while an update waits, so this names the section.
  e('Setup & updates', 'DROIDEX app', [
    'current version',
    'new version',
    'app version',
    'installed version',
    'check for updates',
    'update check',
  ]),
  e('Setup & updates', 'Keep DROIDEX up to date', [
    'app update',
    'auto update',
    'download update',
    'version',
  ]),
  e('Setup & updates', 'Run setup again', ['onboarding', 'first run', 'setup tour', 'wizard']),

  // ── Configuration ────────────────────────────────────────────────────────
  e('Configuration', 'Default models', [
    'model',
    'default model',
    'reasoning effort',
    'harness',
    ...Object.values(PROVIDER_LABELS).map((name) => name.toLowerCase()),
    'new chat model',
  ]),
  e('Configuration', 'Transcript', [
    'tool activity',
    'compact',
    'balanced',
    'detailed',
    'density',
    'fold',
    'tool calls',
    'step by step',
  ]),
  e('Configuration', 'Inline code diffs', ['inline diffs', 'diffs', 'code diff', 'file edits']),
  e('Configuration', 'Default autonomy', [
    'autonomy',
    'permissions',
    'off',
    'low',
    'medium',
    'high',
    'bypass',
    'bypass permissions',
    'default autonomy',
  ]),
  e('Configuration', 'Side chats open in', [
    'side chat',
    'btw',
    'side pane',
    'popup',
    'floating window',
    'docked',
  ]),
  e('Configuration', 'Sessions', ['session defaults']),

  // ── Worktrees ────────────────────────────────────────────────────────────
  e('Worktrees', 'Worktrees', [
    'git worktree',
    'linked checkout',
    'remove worktree',
    'delete worktree',
    'clean worktree',
    'branch worktree',
    'refresh worktrees',
    'scan worktrees',
  ]),
  e('Worktrees', 'Default for new chats', [
    'default worktree',
    'new chat worktree',
    'new session worktree',
    'work locally',
    'temporary worktree',
    'persistent worktree',
    'start location',
  ]),
  e('Worktrees', 'Automatic cleanup', [
    'auto clean worktrees',
    'temporary worktree cleanup',
    'delete finished worktrees',
  ]),

  // ── Privacy & diagnostics ────────────────────────────────────────────────
  e('Privacy & diagnostics', 'Automatic diagnostics', [
    'sentry',
    'telemetry',
    'crash reports',
    'release health',
    'minidump',
    'profile id',
    'ops data',
  ]),
  e('Privacy & diagnostics', 'Anonymous usage analytics', [
    'usage analytics',
    'analytics',
    'posthog',
    'installation id',
    'active users',
    'opt out',
  ]),

  // ── Keyboard shortcuts ───────────────────────────────────────────────────
  e('Keyboard shortcuts', 'Keyboard shortcuts', ['hotkeys', 'keymap', 'key bindings', 'cmd']),
  ...SHORTCUT_DEFINITIONS.map((definition) => e('Keyboard shortcuts', definition.label)),

  // ── Integrations and archive ─────────────────────────────────────────────
  e('Computer use', 'Computer use', [
    'macos permissions',
    'accessibility',
    'screen recording',
    'full disk access',
    'control my mac',
  ]),
  e('Computer use', 'iOS apps', ['simulator', 'xcode', 'iphone']),
  e('MCP servers', 'MCP servers', ['tools server', 'model context protocol']),
  e('MCP servers', 'Connectors', ['connect', 'notion', 'linear', 'gmail', 'email', 'oauth']),
  e('Skills', 'Skills', [
    'skill',
    'skill.md',
    'agents folder',
    'duplicate skills',
    'shared skills',
  ]),
  e('Passwords & keys', 'Passwords & keys', [
    'secrets',
    'logins',
    'tokens',
    'api keys',
    'passwords',
    'credentials',
    'keychain',
    'github tokens',
    'figma',
    'figma token',
    'personal access token',
  ]),
  e('Passwords & keys', 'Browser profiles', [
    'signed-in sites',
    'work profile',
    'cookies',
    'import cookies',
    'chrome',
    'arc',
    'brave',
    'browser sign in',
  ]),
  e('DroidProxy', 'DroidProxy', [
    'oauth',
    'subscriptions',
    'connect claude',
    'connect codex',
    'connect gemini',
    'kimi',
    'sign in',
  ]),
  e('DroidProxy', 'Local proxy', ['localhost', '8317', 'port']),
  e('DroidProxy', 'Proxy models in Droid', [
    'apply models',
    'custom models',
    'factory settings',
    'droidproxy models',
  ]),
  e('Archived chats', 'Archived chats', ['hidden chats', 'restore chat', 'delete chat']),
];

/** Where a result leads: a page, or one setting on it. */
export interface SettingsTarget {
  tab: SettingsTab;
  label?: string;
}

export const isSameSetting = (a: SettingsTarget, b: SettingsTarget) =>
  a.tab === b.tab && a.label === b.label;

interface SettingsMatch {
  /** The word that was found, when it is not in the name. */
  via?: string;
}

export interface SettingsSearchGroup extends SettingsMatch {
  tab: SettingsTab;
  settings: (SettingsMatch & { label: string })[];
  /** What the search opens first when this is the best page. */
  best: SettingsTarget;
}

const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Every word of the query starts a word of the text. */
const hasWords = (text: string, words: readonly string[]) =>
  words.every((word) => ` ${normalize(text)}`.includes(` ${word}`));

function matchEntry(
  { tab, label, keywords = [] }: SettingsSearchEntry,
  words: readonly string[],
): (SettingsMatch & { score: number }) | null {
  const query = words.join(' ');
  const name = normalize(label);
  if (name === query) return { score: 100 };
  if (name.startsWith(query)) return { score: 80 };
  const keyword = keywords.find((word) => normalize(word) === query);
  const isNamed = hasWords(label, words);
  if (keyword) return isNamed ? { score: 70 } : { score: 70, via: keyword };
  if (isNamed) return { score: 60 };
  const near = keywords.find((word) => hasWords(word, words));
  if (near) return { score: 50, via: near };
  // Words from both the page and the setting, as in "appearance font".
  const isAcross = !hasWords(tab, words) && hasWords([tab, label, ...keywords].join(' '), words);
  return isAcross ? { score: 30 } : null;
}

export const NO_HIDDEN_TABS: ReadonlySet<SettingsTab> = new Set();

/** The pages with something that matches, best first, leaving out `hiddenTabs`. */
export function searchSettings(
  query: string,
  hiddenTabs: ReadonlySet<SettingsTab> = NO_HIDDEN_TABS,
): SettingsSearchGroup[] {
  const words = normalize(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];

  const pages = new Map<SettingsTab, { group: SettingsSearchGroup; score: number }>();
  for (const entry of SETTINGS_SEARCH_ENTRIES) {
    const { tab, label } = entry;
    const match = hiddenTabs.has(tab) ? null : matchEntry(entry, words);
    if (!match) continue;
    const isPage = label === tab;
    // Between equals a whole page comes first.
    const score = match.score + (isPage ? 1 : 0);
    const page = pages.get(tab) ?? { group: { tab, settings: [], best: { tab } }, score: 0 };
    pages.set(tab, page);
    if (isPage) page.group.via = match.via;
    else page.group.settings.push({ label, via: match.via });
    if (score > page.score) {
      page.score = score;
      page.group.best = isPage ? { tab } : { tab, label };
    }
  }
  return [...pages.values()].sort((a, b) => b.score - a.score).map(({ group }) => group);
}

/** The text in pieces, with the parts the query found marked. */
export function splitMatches(text: string, query: string): { text: string; isMatch: boolean }[] {
  const words = normalize(query).split(' ').filter(Boolean);
  if (words.length === 0) return [{ text, isMatch: false }];
  const found = new RegExp(`(?<![\\p{L}\\p{N}])(${words.join('|')})`, 'giu');
  return text
    .split(found)
    .map((piece, index) => ({ text: piece, isMatch: index % 2 === 1 }))
    .filter((piece) => piece.text);
}

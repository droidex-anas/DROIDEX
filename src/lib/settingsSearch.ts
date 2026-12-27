// Searchable catalog of settings: tab titles plus the labels/keywords users
// actually type ("play sound", "theme", "autonomy"). Used by the settings shell
// to filter the nav, jump to the right screen, and list matching controls.

import {
  FINISH_NOTIFICATION_TEST_ACTION,
  FINISH_NOTIFICATION_TOGGLES,
} from './finishNotificationControls';
import { SHORTCUT_DEFINITIONS } from './shortcuts';

export type SettingsTab =
  | 'General'
  | 'Setup & updates'
  | 'Personalisation'
  | 'Remote'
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
  /** Human label shown in search hits (usually the control name). */
  label: string;
  /** Extra tokens matched case-insensitively. */
  keywords?: string[];
}

function e(tab: SettingsTab, label: string, keywords: string[] = []): SettingsSearchEntry {
  return { tab, label, keywords };
}

const SHORTCUT_KEYWORDS = ['hotkeys', 'keymap', 'bindings', 'shortcuts', 'cmd'];

/** Indexed settings content for every tab, plus each tab's name and common aliases. */
const SETTINGS_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  e('Personalisation', 'Personalisation & memory', [
    'personalisation',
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
  e('Remote', 'Remote access', [
    'phone',
    'pair',
    'authenticator',
    'trusted devices',
    'relay',
    'keep awake',
    'remote control',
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
  e('Appearance', 'Themes', [
    'preset theme',
    'palette',
    'preset',
    'custom theme',
    'new theme',
    'import theme',
    'export theme',
  ]),
  e('Appearance', 'Save as theme', ['save colors', 'make your own', 'custom colors']),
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
  e('Setup & updates', 'Sign-in', [
    'login',
    'auth',
    'account',
    'factory',
    'signed in',
    'connect devin',
    'devin auth login',
    'connect opencode',
    'opencode auth login',
  ]),
  e('Setup & updates', 'Current version', ['app version', 'installed version']),
  e('Setup & updates', 'Check for updates', ['check for updates', 'update check']),
  e('Setup & updates', 'Keep DROIDEX up to date', [
    'app update',
    'auto update',
    'download update',
    'version',
  ]),
  e('Setup & updates', 'Run setup again', ['onboarding', 'first run', 'setup tour', 'wizard']),

  // ── Configuration ────────────────────────────────────────────────────────
  e('Configuration', 'Model selector', [
    'model picker',
    'effort slider',
    'classic list',
    'composer model',
    'selector style',
  ]),
  e('Configuration', 'Default models', [
    'default model',
    'reasoning effort',
    'harness',
    'droid',
    'claude code',
    'codex',
    'devin',
    'opencode',
    'new chat model',
  ]),
  e('Configuration', 'Tool activity', [
    'compact',
    'balanced',
    'detailed',
    'density',
    'fold',
    'tool calls',
    'step by step',
    'transcript',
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
    'branch worktree',
  ]),
  e('Worktrees', 'Automatic cleanup', [
    'auto clean worktrees',
    'temporary worktree cleanup',
    'delete finished worktrees',
  ]),
  e('Worktrees', 'Refresh', ['scan worktrees', 'reload worktrees']),
  e('Worktrees', 'Remove worktree', ['delete worktree', 'clean worktree']),

  // ── Privacy & diagnostics ────────────────────────────────────────────────
  e('Privacy & diagnostics', 'Crash reports and Release Health', [
    'sentry',
    'diagnostics',
    'privacy',
    'telemetry',
    'crash',
    'release health',
    'automatic diagnostics',
  ]),
  e('Privacy & diagnostics', 'Automatic diagnostics', [
    'crash reports',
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
  ...SHORTCUT_DEFINITIONS.map((definition) =>
    e('Keyboard shortcuts', definition.label, SHORTCUT_KEYWORDS),
  ),

  // ── Tab names and common aliases ─────────────────────────────────────────
  e('Computer use', 'Computer use', [
    'macos permissions',
    'accessibility',
    'screen recording',
    'full disk access',
    'control my mac',
  ]),
  e('MCP servers', 'MCP servers', ['mcp', 'tools server', 'model context protocol']),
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
  e('DroidProxy', 'DroidProxy', ['droidproxy', 'proxy', 'localhost:8317']),
  e('DroidProxy', 'Subscriptions', [
    'oauth',
    'subscription',
    'connect claude',
    'connect codex',
    'connect gemini',
    'kimi',
    'sign in',
  ]),
  e('DroidProxy', 'Proxy models in Droid', [
    'apply models',
    'custom models',
    'factory settings',
    'droidproxy models',
  ]),
  e('Archived chats', 'Archived chats', ['archive', 'archived', 'hidden chats']),
];

export interface SettingsSearchHit {
  tab: SettingsTab;
  label: string;
  score: number;
}

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, ' ');
}

function entryHaystack(entry: SettingsSearchEntry): string {
  return [entry.tab, entry.label, ...(entry.keywords ?? [])].join(' ').toLowerCase();
}

/** True if this tab should stay visible for the current query. */
export function tabMatchesQuery(tab: SettingsTab, query: string): boolean {
  const q = normalizeQuery(query);
  if (!q) return true;
  if (tab.toLowerCase().includes(q)) return true;
  return SETTINGS_SEARCH_ENTRIES.some(
    (entry) => entry.tab === tab && entryHaystack(entry).includes(q),
  );
}

function scoreEntry(entry: SettingsSearchEntry, q: string): number {
  const label = entry.label.toLowerCase();
  const tab = entry.tab.toLowerCase();
  const keywords = entry.keywords ?? [];
  if (label === q || tab === q) return 100;
  if (label.startsWith(q) || tab.startsWith(q)) return 80;
  if (keywords.some((k) => k.toLowerCase() === q)) return 70;
  if (label.includes(q)) return 60;
  if (keywords.some((k) => k.toLowerCase().includes(q))) return 50;
  if (tab.includes(q)) return 40;
  if (entryHaystack(entry).includes(q)) return 30;
  return 0;
}

export const NO_HIDDEN_TABS: ReadonlySet<SettingsTab> = new Set();

/**
 * Ranked setting hits for the query, leaving out `hiddenTabs`. Empty query → no
 * hits (caller shows normal browsing). Scores prefer label prefix/containment
 * over keyword-only matches.
 */
export function searchSettings(
  query: string,
  hiddenTabs: ReadonlySet<SettingsTab> = NO_HIDDEN_TABS,
  limit = 16,
): SettingsSearchHit[] {
  const q = normalizeQuery(query);
  if (!q) return [];

  const hits: SettingsSearchHit[] = [];
  for (const entry of SETTINGS_SEARCH_ENTRIES) {
    if (hiddenTabs.has(entry.tab)) continue;
    const score = scoreEntry(entry, q);
    if (score > 0) hits.push({ tab: entry.tab, label: entry.label, score });
  }

  hits.sort((a, b) => b.score - a.score || a.label.localeCompare(b.label));
  const seen = new Set<string>();
  const unique: SettingsSearchHit[] = [];
  for (const hit of hits) {
    const key = `${hit.tab}::${hit.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(hit);
    if (unique.length >= limit) break;
  }
  return unique;
}

/** Best tab to open for a query, or null when no visible tab matches. */
export function bestTabForQuery(
  query: string,
  hiddenTabs: ReadonlySet<SettingsTab> = NO_HIDDEN_TABS,
): SettingsTab | null {
  const hits = searchSettings(query, hiddenTabs, 1);
  return hits[0]?.tab ?? null;
}

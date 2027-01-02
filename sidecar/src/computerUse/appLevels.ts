import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  AGENT_CURSORS,
  COMPUTER_USE_LEVELS,
  type AgentCursorLook,
  type ComputerUseApp,
  type ComputerUseCommand,
  type ComputerUseLevel,
} from '@droidex/protocol';
import { droidexUserDataDir } from '../droidexPaths.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';

const appSchema = z
  .object({
    bundleId: z.string().min(1).max(255),
    name: z.string().min(1).max(255),
    level: z.enum(COMPUTER_USE_LEVELS),
  })
  .strict();
const fileSchema = z
  .object({
    others: z.enum(COMPUTER_USE_LEVELS),
    cursor: z.enum(AGENT_CURSORS),
    apps: z.array(appSchema),
  })
  .strict();
const UNSET: z.infer<typeof fileSchema> = { others: 'ask', cursor: 'droidex', apps: [] };

export const computerUseCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('computerUse.list') }).strict(),
  z.object({ type: z.literal('computerUse.listInstalled') }).strict(),
  z.object({ type: z.literal('computerUse.setLevel'), app: appSchema }).strict(),
  z
    .object({ type: z.literal('computerUse.setOthers'), level: z.enum(COMPUTER_USE_LEVELS) })
    .strict(),
  z.object({ type: z.literal('computerUse.setCursor'), cursor: z.enum(AGENT_CURSORS) }).strict(),
  z
    .object({
      type: z.literal('computerUse.picture'),
      appSessionId: z.string().min(1),
      app: z.string().max(255),
    })
    .strict(),
  z
    .object({ type: z.literal('computerUse.dismiss'), bundleId: z.string().min(1).max(255) })
    .strict(),
]) satisfies z.ZodType<ComputerUseCommand>;

// Agents may look at a browser, but its pages hold the user's signed-in accounts.
const BROWSERS: ComputerUseApp[] = [
  { bundleId: 'com.apple.Safari', name: 'Safari', level: 'read' },
  { bundleId: 'com.google.Chrome', name: 'Google Chrome', level: 'read' },
  { bundleId: 'org.mozilla.firefox', name: 'Firefox', level: 'read' },
  { bundleId: 'com.microsoft.edgemac', name: 'Microsoft Edge', level: 'read' },
  { bundleId: 'company.thebrowser.Browser', name: 'Arc', level: 'read' },
  { bundleId: 'com.brave.Browser', name: 'Brave Browser', level: 'read' },
];

// These change the Mac itself, so they keep asking whatever the other apps may do.
const SYSTEM_APPS: ComputerUseApp[] = [
  { bundleId: 'com.apple.DiskUtility', name: 'Disk Utility', level: 'ask' },
  { bundleId: 'com.apple.systempreferences', name: 'System Settings', level: 'ask' },
  { bundleId: 'com.apple.Terminal', name: 'Terminal', level: 'ask' },
];
// The same for the parts of macOS that are no app of their own.
const SYSTEM_PARTS = new Set([
  'com.apple.controlcenter',
  'com.apple.dock',
  'com.apple.notificationcenterui',
  'com.apple.spotlight',
  'com.apple.systemuiserver',
]);

// The user answers these: DROIDEX's own approvals, the prompts macOS shows for
// passwords and permissions, and the keychain that holds the secrets vault.
const USER_ONLY = new Set([
  'com.apple.accessibility.universalaccessauthwarn',
  'com.apple.coreservices.uiagent',
  'com.apple.keychainaccess',
  'com.apple.localauthentication.uiagent',
  'com.apple.loginwindow',
  'com.apple.netauthagent',
  'com.apple.passwords',
  'com.apple.securityagent',
  'com.apple.usernotificationcenter',
]);

// The same on Windows, where an app goes by its program's name. UAC shows consent.
const WINDOWS_BROWSERS: ComputerUseApp[] = [
  { bundleId: 'chrome', name: 'Google Chrome', level: 'read' },
  { bundleId: 'firefox', name: 'Firefox', level: 'read' },
  { bundleId: 'msedge', name: 'Microsoft Edge', level: 'read' },
  { bundleId: 'arc', name: 'Arc', level: 'read' },
  { bundleId: 'brave', name: 'Brave', level: 'read' },
];
const WINDOWS_SYSTEM_APPS: ComputerUseApp[] = [
  { bundleId: 'systemsettings', name: 'Settings', level: 'ask' },
  { bundleId: 'control', name: 'Control Panel', level: 'ask' },
  { bundleId: 'taskmgr', name: 'Task Manager', level: 'ask' },
  { bundleId: 'regedit', name: 'Registry Editor', level: 'ask' },
  { bundleId: 'cmd', name: 'Command Prompt', level: 'ask' },
  { bundleId: 'powershell', name: 'Windows PowerShell', level: 'ask' },
  { bundleId: 'pwsh', name: 'PowerShell', level: 'ask' },
  { bundleId: 'windowsterminal', name: 'Windows Terminal', level: 'ask' },
];
const WINDOWS_SYSTEM_PARTS = new Set([
  // Frames every Store app, and stands in for one that Windows has suspended.
  'applicationframehost',
  'powershell_ise',
  'searchhost',
  'shellexperiencehost',
  'startmenuexperiencehost',
]);
const WINDOWS_USER_ONLY = new Set([
  'consent',
  'credentialuibroker',
  'droidex',
  'electron',
  'lockapp',
  'logonui',
]);

function builtIn(platform: NodeJS.Platform) {
  return platform === 'win32'
    ? {
        browsers: WINDOWS_BROWSERS,
        systemApps: WINDOWS_SYSTEM_APPS,
        systemParts: WINDOWS_SYSTEM_PARTS,
      }
    : { browsers: BROWSERS, systemApps: SYSTEM_APPS, systemParts: SYSTEM_PARTS };
}

export function isUserOnlyApp(bundleId: string, platform = process.platform): boolean {
  const id = bundleId.toLowerCase();
  if (platform === 'win32' && WINDOWS_USER_ONLY.has(id)) return true;
  return id === 'app.droidex' || id.startsWith('app.droidex.') || USER_ONLY.has(id);
}

/** Whether an app is a part of macOS or Windows that asks unless a card or Settings says otherwise. */
export function isPartOfSystem(bundleId: string, platform = process.platform): boolean {
  const id = bundleId.toLowerCase();
  const { systemApps, systemParts } = builtIn(platform);
  return systemParts.has(id) || systemApps.some((app) => app.bundleId.toLowerCase() === id);
}

export function levelAllows(level: ComputerUseLevel, needed: ComputerUseLevel): boolean {
  return COMPUTER_USE_LEVELS.indexOf(level) >= COMPUTER_USE_LEVELS.indexOf(needed);
}

interface Saved {
  /** Every app that has no level of its own. */
  others: ComputerUseLevel;
  cursor: AgentCursorLook;
  apps: Map<string, ComputerUseApp>;
}

/** The level the user gave each app, and the look of the agents' cursor. The sidecar is their one owner. */
export class AppLevels {
  private saved: Saved | null = null;
  private writes: Promise<void> = Promise.resolve();

  constructor(
    private readonly file = join(droidexUserDataDir(), 'computer-use.json'),
    private readonly platform = process.platform,
  ) {}

  get others(): ComputerUseLevel {
    return this.load().others;
  }

  /** A look grants nothing, so one that can't be read is DROIDEX's own, and the browser still works. */
  get cursor(): AgentCursorLook {
    try {
      return this.load().cursor;
    } catch {
      return UNSET.cursor;
    }
  }

  /** The apps with a level of their own: the user's, or the one they start with. */
  list(): ComputerUseApp[] {
    const { apps } = this.load();
    const { browsers, systemApps } = builtIn(this.platform);
    const present = browsers.filter(
      ({ name }) => this.platform === 'win32' || existsSync(`/Applications/${name}.app`),
    );
    const untouched = [...present, ...systemApps].filter(
      ({ bundleId }) => !apps.has(bundleId.toLowerCase()),
    );
    return [...apps.values(), ...untouched].sort((a, b) => a.name.localeCompare(b.name));
  }

  of(bundleId: string): ComputerUseLevel {
    const id = bundleId.toLowerCase();
    const { apps, others } = this.load();
    const { browsers, systemApps, systemParts } = builtIn(this.platform);
    const app =
      apps.get(id) ??
      [...browsers, ...systemApps].find(({ bundleId: known }) => known.toLowerCase() === id);
    return app?.level ?? (systemParts.has(id) ? 'ask' : others);
  }

  /** Applies at once; resolves when it is saved. */
  set(app: ComputerUseApp): Promise<void> {
    this.load().apps.set(app.bundleId.toLowerCase(), app);
    return this.save();
  }

  /** Applies at once; resolves when it is saved. */
  setOthers(level: ComputerUseLevel): Promise<void> {
    this.load().others = level;
    return this.save();
  }

  /** Applies at once; resolves when it is saved. */
  setCursor(cursor: AgentCursorLook): Promise<void> {
    this.load().cursor = cursor;
    return this.save();
  }

  private save(): Promise<void> {
    const saved = this.load();
    const content = `${JSON.stringify({ ...saved, apps: [...saved.apps.values()] }, null, 2)}\n`;
    const write = this.writes.then(() => writeFileAtomically(this.file, content));
    this.writes = write.catch(() => undefined);
    return write;
  }

  // A file that cannot be read stops computer use rather than reopening apps
  // the user had restricted.
  private load(): Saved {
    if (this.saved) return this.saved;
    let saved = UNSET;
    try {
      saved = fileSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error(`DROIDEX could not read ${this.file}. Fix or delete it, then try again.`, {
          cause: error,
        });
    }
    this.saved = {
      ...saved,
      apps: new Map(saved.apps.map((app) => [app.bundleId.toLowerCase(), app] as const)),
    };
    return this.saved;
  }
}

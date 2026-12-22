import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  COMPUTER_USE_LEVELS,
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
const fileSchema = z.array(appSchema);

export const computerUseCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('computerUse.list') }).strict(),
  z.object({ type: z.literal('computerUse.setLevel'), app: appSchema }).strict(),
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

export function isUserOnlyApp(bundleId: string): boolean {
  const id = bundleId.toLowerCase();
  return id === 'app.droidex' || id.startsWith('app.droidex.') || USER_ONLY.has(id);
}

export function levelAllows(level: ComputerUseLevel, needed: ComputerUseLevel): boolean {
  return COMPUTER_USE_LEVELS.indexOf(level) >= COMPUTER_USE_LEVELS.indexOf(needed);
}

/** The level the user gave each app. The sidecar is its one owner. */
export class AppLevels {
  private apps: Map<string, ComputerUseApp> | null = null;
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly file = join(droidexUserDataDir(), 'computer-use.json')) {}

  /** The apps the user set a level for, and the installed browsers. */
  list(): ComputerUseApp[] {
    const saved = this.load();
    const browsers = BROWSERS.filter(
      ({ bundleId, name }) =>
        !saved.has(bundleId.toLowerCase()) && existsSync(`/Applications/${name}.app`),
    );
    return [...saved.values(), ...browsers].sort((a, b) => a.name.localeCompare(b.name));
  }

  of(bundleId: string): ComputerUseLevel {
    const id = bundleId.toLowerCase();
    const app = this.load().get(id) ?? BROWSERS.find((it) => it.bundleId.toLowerCase() === id);
    return app?.level ?? 'ask';
  }

  /** Applies at once; resolves when it is saved. */
  set(app: ComputerUseApp): Promise<void> {
    const apps = this.load();
    apps.set(app.bundleId.toLowerCase(), app);
    const content = `${JSON.stringify([...apps.values()], null, 2)}\n`;
    const write = this.writes.then(() => writeFileAtomically(this.file, content));
    this.writes = write.catch(() => undefined);
    return write;
  }

  // A file that cannot be read stops computer use rather than reopening apps
  // the user had restricted.
  private load(): Map<string, ComputerUseApp> {
    if (this.apps) return this.apps;
    let saved: ComputerUseApp[] = [];
    try {
      saved = fileSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error(`DROIDEX could not read ${this.file}. Fix or delete it, then try again.`, {
          cause: error,
        });
    }
    this.apps = new Map(saved.map((app) => [app.bundleId.toLowerCase(), app] as const));
    return this.apps;
  }
}

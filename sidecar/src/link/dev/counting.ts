// What a copy counts and reports: the real code from electron/, without Electron. It
// sends to COUNT_URL alone, on this machine, and otherwise to a closed port.
import { join } from 'node:path';

interface Ids {
  userId: string | null;
  pcId: string | null;
}
type Handler = (input?: object) => Promise<Ids>;

/** What a copy uses of the untyped modules in electron/. */
interface Electron {
  createAnonymousIdentity: (options: object) => object;
  registerAnonymousIdentityIpc: (options: object) => void;
  createUsageAnalytics: (options: object) => {
    registerIpc: (desktopIpc: object, linkedUser: object) => void;
    reportActive: () => Promise<void>;
  };
  createDiagnostics: (options: object) => { reportFeedback: (report: object) => Promise<unknown> };
  createLinkedUser: (options: object) => {
    answer: (message: unknown, reply: (answer: object) => void) => boolean;
  };
}

export function createCounting(fromElectron: NodeJS.Require, profile: string) {
  const host = new URL(process.env.COUNT_URL ?? 'http://127.0.0.1:9');
  if (host.hostname !== '127.0.0.1') throw new Error('A copy only reports to this machine.');
  const electron = Object.assign(
    {},
    ...['anonymousIdentity', 'usageAnalytics', 'diagnostics', 'linkedUser'].map((name): unknown =>
      fromElectron(`./${name}.cjs`),
    ),
  ) as Electron;
  const app = {
    getPath: (name: string) => (name === 'userData' ? profile : join(profile, name)),
    getVersion: () => '0.0.0',
    isPackaged: false,
  };
  const logError = (message: string, error: unknown) => {
    console.error(message, error);
  };
  // Each report is a day later, because a PC counts once a day.
  let days = 0;
  const now = () => new Date(Date.now() + days * 24 * 60 * 60_000);
  const identity = electron.createAnonymousIdentity({ app, logError });
  const usageAnalytics = electron.createUsageAnalytics({
    ...{ app, identity, logError, now, env: {} },
    projectKey: 'copy',
    host: host.href,
  });
  const diagnostics = electron.createDiagnostics({
    ...{ app, identity, logError },
    dsn: `http://copy@${host.host}/1`,
  });
  const linkedUser = electron.createLinkedUser({ identity, usageAnalytics, diagnostics });

  const handlers = new Map<string, Handler>();
  const desktopIpc = { handle: (name: string, run: Handler) => handlers.set(name, run) };
  usageAnalytics.registerIpc(desktopIpc, linkedUser);
  electron.registerAnonymousIdentityIpc({
    ...{ desktopIpc, identity, linkedUser, usageAnalytics, diagnostics },
  });
  const settings = async (name: string, input?: object) => {
    const ids = await handlers.get(name)?.(input);
    return `user ${String(ids?.userId)} pc ${String(ids?.pcId)}`;
  };

  return {
    answer: linkedUser.answer,
    commands: {
      ids: () => settings('anonymous-identity-get'),
      newid: () => settings('anonymous-identity-renew'),
      counting: (value: string) =>
        settings('usage-analytics-preference-set', { enabled: value === 'on' }),
      active: async () => {
        days++;
        await usageAnalytics.reportActive();
        return settings('anonymous-identity-get');
      },
      bug: async () => {
        await diagnostics.reportFeedback({ category: 'bug', description: 'A bug in a copy.' });
        return settings('anonymous-identity-get');
      },
    },
  };
}

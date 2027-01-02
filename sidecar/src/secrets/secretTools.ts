import { tool } from '@factory/droid-sdk/node';
import { z } from 'zod';

import {
  SECRET_SERVICES,
  type SecretConnection,
  type SecretRequest,
  type SecretRun,
  type SecretService,
  type SessionSummary,
} from '@droidex/protocol';
import { chatFolder } from '../droidexPaths.js';
import { jsonResult, safeTool } from '../mcpToolUtils.js';
import type { SessionInteractions } from '../SessionInteractions.js';
import { plainText, secretCards, STILL_WAITING, type CardScope } from './secretCards.js';
import type { outsideRunInput } from './secretRunner.js';
import {
  planSecretRun,
  runSecretCommand,
  secretName,
  secretRunInput,
  type SecretRunInput,
} from './secretRunner.js';
import type { ProgramSettings, SecretOwner, SecretsChannel } from './secretsChannel.js';

// The agent never holds a secret's value. It asks for one by name, runs
// commands that DROIDEX starts with the value injected, and gives programs a
// stand-in that main swaps for the value on its way out. The user approves each
// command, and each site a secret is used with, on a card; the approval itself
// reaches main only from the app window, never over the bridge.

export interface SecretToolsHost {
  channel: SecretsChannel;
  interactions: Pick<SessionInteractions, 'openSecretCard' | 'showSecretCard' | 'findSecretCard'>;
  session: (appSessionId: string) => Pick<SessionSummary, 'cwd' | 'teammate'> | undefined;
}

/**
 * Who is calling: a chat in DROIDEX, or an agent outside it. The tools work
 * the same for both; the scope says where cards live and where runs happen.
 */
export interface SecretScope extends CardScope {
  owner: SecretOwner;
  /** The folder this run happens in. Its cwd must stay inside it. */
  runFolder(input: SecretRunInput): string;
  showRequest(request: Omit<SecretRequest, 'appSessionId'>): void;
  showRun(run: Omit<SecretRun, 'appSessionId'>): void;
  showConnection(connection: Omit<SecretConnection, 'appSessionId'>): void;
}

const requestInput = {
  name: secretName.describe(
    'The environment variable name commands will read, such as GH_TOKEN or NPM_TOKEN.',
  ),
  label: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe(
      'A short name the user will recognize later in their saved secrets: what it is and what it is for, such as "GitHub token for release uploads". Not the variable name.',
    ),
  service: z
    .string()
    .max(40)
    .optional()
    .describe(
      `Who issued it, one of ${SECRET_SERVICES.join(', ')}. DROIDEX checks the value with that service, so use other for every other provider, OpenAI-compatible ones included.`,
    ),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe('One sentence the user sees: what you will do with it and why.'),
  pasted: z
    .string()
    .trim()
    .min(8)
    .max(16_384)
    .optional()
    .describe('The value, only when the user already pasted it in this chat.'),
};

/** The tools for a chat in DROIDEX. */
export function secretTools(appSessionId: () => string, host: SecretToolsHost) {
  return secretToolsFor(() => chatScope(appSessionId(), host), host.channel, secretRunInput);
}

function chatScope(chat: string, host: SecretToolsHost): SecretScope {
  return {
    owner: { appSessionId: chat },
    openCard: (key) => host.interactions.openSecretCard(chat, key),
    findCard: (key) => host.interactions.findSecretCard(chat, key),
    runFolder: () => {
      const session = host.session(chat);
      if (!session) throw new Error('This DROIDEX chat is no longer open.');
      return session.cwd.trim() ? session.cwd : chatFolder(session.teammate);
    },
    showRequest: (request) => {
      host.interactions.showSecretCard(chat, request.requestId, {
        type: 'secret.requested',
        request: { appSessionId: chat, ...request },
      });
    },
    showRun: (run) => {
      host.interactions.showSecretCard(chat, run.requestId, {
        type: 'secret.run_requested',
        run: { appSessionId: chat, ...run },
      });
    },
    showConnection: (connection) => {
      host.interactions.showSecretCard(chat, connection.requestId, {
        type: 'secret.connection_requested',
        connection: { appSessionId: chat, ...connection },
      });
    },
  };
}

export function secretToolsFor(
  currentScope: () => SecretScope,
  channel: SecretsChannel,
  runInput: typeof secretRunInput | typeof outsideRunInput,
) {
  const cards = secretCards(channel);

  return [
    tool(
      'secret_request',
      [
        'Ask the user for a token, API key or password. Never ask the user to paste a secret into the chat, and never read one from a file.',
        'The user pastes it into a DROIDEX card or picks a saved one; you get only its name, never the value. Then use that name with secret_run for a command that needs it, or with secret_connect for a program that keeps a key in its config.',
        'If the user already pasted the value in the chat, pass it as pasted so they need not paste it again: they only confirm saving it. Then use it by name, and never write the value itself anywhere.',
        'For the sign-in form of a website open in the DROIDEX browser, use browser_fill_login instead.',
        'Returns granted (with the name to use), declined, or waiting: then call again with the same name to keep waiting.',
      ].join(' '),
      requestInput,
      safeTool(async (input: z.infer<z.ZodObject<typeof requestInput>>) => {
        const scope = currentScope();
        const key = `request:${input.name}`;
        let card = scope.findCard(key);
        if (!card) {
          const label = plainText(input.label);
          if (!label) throw new Error('Give the secret a label the user can read.');
          const service = serviceOf(input.service);
          const reason = plainText(input.reason);
          const { card: asked, opened } = await cards.open(scope, key, (requestId) =>
            channel.request({
              kind: 'open-request',
              requestId,
              ...scope.owner,
              name: input.name,
              label,
              service,
              reason,
              ...(input.pasted === undefined ? {} : { pasted: input.pasted }),
            }),
          );
          if (opened.exists) {
            asked.close();
            return granted(input.name);
          }
          card = asked;
          scope.showRequest({
            requestId: card.requestId,
            name: input.name,
            label,
            service,
            reason,
            saved: opened.saved,
            ...(input.pasted === undefined ? {} : { pastedEnding: input.pasted.slice(-4) }),
          });
        }
        const decision = await cards.decision(scope, card);
        if (decision === 'timeout') return jsonResult(STILL_WAITING);
        card.close();
        return decision.kind === 'granted'
          ? granted(decision.name)
          : jsonResult({ status: 'declined' });
      }),
    ),
    tool(
      'secret_run',
      'Run one command with saved secrets, without a shell. Each name in secrets becomes an environment variable of the same name, so name the variable the program reads: GH_TOKEN for gh, NODE_AUTH_TOKEN for npm, and so on. stdin writes one secret to the command’s input (gh secret set, wrangler secret put). The user approves every run on a card showing the exact command; logins that store a token on this computer are refused. Output comes back with the usual spellings of each secret (plain, base64, hex, URL-encoded) replaced by [secret NAME]; a program can still print one in a disguised form. Returns waiting while the user decides: call again with the same arguments to keep waiting.',
      runInput,
      safeTool(async (input: SecretRunInput) => {
        const scope = currentScope();
        const plan = await planSecretRun(input, scope.runFolder(input));
        const key = `run:${JSON.stringify([plan.argv, plan.resolvedPath, plan.identity, plan.secrets, plan.stdin, plan.cwd, plan.timeoutMs])}`;
        let card = scope.findCard(key);
        if (!card) {
          const run = {
            argv: plan.argv,
            resolvedPath: plan.resolvedPath,
            secrets: plan.secrets,
            ...(plan.stdin ? { stdin: plan.stdin } : {}),
            cwd: plan.cwd,
          };
          ({ card } = await cards.open(scope, key, (requestId) =>
            channel.request({ kind: 'open-run', requestId, ...scope.owner, ...run }),
          ));
          scope.showRun({ requestId: card.requestId, ...run, warnings: plan.warnings });
        }
        const decision = await cards.decision(scope, card);
        if (decision === 'timeout') return jsonResult(STILL_WAITING);
        try {
          if (decision.kind !== 'approved')
            return jsonResult({ status: 'declined', message: 'The user declined this run.' });
          card.setRunning();
          const { values } = await channel.request({
            kind: 'take-values',
            requestId: card.requestId,
          });
          if (!card.isCurrent()) throw new Error('The turn was stopped before this finished.');
          return jsonResult({
            status: 'ran',
            ...(await runSecretCommand(plan, values, card.signal)),
          });
        } finally {
          card.close();
        }
      }),
    ),
    tool(
      'secret_connect',
      [
        'Let a program use a saved API key that never leaves DROIDEX: a custom model in ~/.factory/settings.json, a .env, a CLI config, an SDK client.',
        'Give the key’s name and the base URL the program would use, such as https://openrouter.ai/api/v1. Once the user allows it you get a base_url and an api_key. Write both into the program’s config in place of the real ones.',
        'The api_key is a stand-in, not the real key: DROIDEX adds the real one to each request on its way to that site. It is safe to write and show, works only with that base_url, and only while DROIDEX is open on this computer.',
        'The user allows a key once for each site; after that this returns the same settings without asking. For a program that cannot change its base URL, use secret_run.',
        'Returns connected, declined, or waiting: then call again with the same arguments to keep waiting.',
      ].join(' '),
      {
        name: secretName.describe('The saved secret, by the name secret_list gives.'),
        url: z.string().min(1).max(2048).describe('The real base URL of the API, https only.'),
      },
      safeTool(async (input: { name: string; url: string }) => {
        const scope = currentScope();
        const key = `connect:${JSON.stringify([input.name, input.url])}`;
        let card = scope.findCard(key);
        if (!card) {
          const { card: asked, opened } = await cards.open(scope, key, (requestId) =>
            channel.request({ kind: 'open-connection', requestId, ...scope.owner, ...input }),
          );
          if (opened.settings) {
            asked.close();
            return connected(opened.settings, input.url);
          }
          card = asked;
          const { host, service } = opened;
          scope.showConnection({
            requestId: card.requestId,
            name: input.name,
            host,
            warnings: serviceWarnings(input.name, service, host),
          });
        }
        const decision = await cards.decision(scope, card);
        if (decision === 'timeout') return jsonResult(STILL_WAITING);
        try {
          if (decision.kind !== 'approved')
            return jsonResult({ status: 'declined', message: 'The user declined this.' });
          card.setRunning();
          const { settings } = await channel.request({
            kind: 'take-connection',
            requestId: card.requestId,
          });
          return connected(settings, input.url);
        } finally {
          card.close();
        }
      }),
    ),
    tool(
      'secret_list',
      'List the secrets saved in DROIDEX that secret_run and secret_connect can use: name, label, service and status. Never values.',
      {},
      safeTool(async () => {
        const { secrets } = await channel.request({ kind: 'list' });
        return jsonResult({
          secrets: secrets.map(({ name, label, service, status }) => ({
            name,
            label,
            service,
            status,
          })),
        });
      }),
    ),
  ];
}

// The next step is spelled out in the results: a harness that loads tools on
// demand may not have shown the agent the tool it needs next.
function granted(name: string) {
  return jsonResult({
    status: 'granted',
    name,
    next: `To put the key in a config file or .env, call secret_connect with this name and write what it returns. To run a command with it, call secret_run. The name does nothing when written into a file.`,
  });
}

function connected({ baseUrl, apiKey }: ProgramSettings, realUrl: string) {
  return jsonResult({
    status: 'connected',
    base_url: baseUrl,
    api_key: apiKey,
    next: `Write both into the config now: change its base URL from ${realUrl} to this base_url, and set this api_key. The user has allowed this, so do not leave the URL for them to change. The api_key fails with ${realUrl}.`,
  });
}

const SERVICE_DOMAIN: Partial<Record<SecretService, string>> = {
  github: 'github.com',
  openai: 'openai.com',
  anthropic: 'anthropic.com',
  npm: 'npmjs.org',
  factory: 'factory.ai',
  figma: 'figma.com',
};

/** Says so when a key saved for one service would go to another site. */
function serviceWarnings(name: string, service: SecretService, host: string): string[] {
  const domain = SERVICE_DOMAIN[service];
  if (domain === undefined || host === domain || host.endsWith(`.${domain}`)) return [];
  return [`${name} is saved as a key for ${domain}, not for ${host}.`];
}

function serviceOf(value: string | undefined): SecretService {
  return SECRET_SERVICES.find((service) => service === value) ?? 'other';
}

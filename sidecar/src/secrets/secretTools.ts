import { tool } from '@factory/droid-sdk/node';
import { z } from 'zod';

import {
  SECRET_SERVICES,
  type SecretRequest,
  type SecretRun,
  type SecretService,
  type ServerEvent,
} from '@droidex/protocol';
import { jsonResult, safeTool } from '../mcpToolUtils.js';
import type { SecretCard, SessionInteractions } from '../SessionInteractions.js';
import type { outsideRunInput } from './secretRunner.js';
import {
  planSecretRun,
  runSecretCommand,
  secretName,
  secretRunInput,
  type SecretRunInput,
} from './secretRunner.js';
import type { SecretOwner, SecretsChannel } from './secretsChannel.js';

// The agent never holds a secret's value. It asks for one by name, and runs
// commands that DROIDEX starts with the value injected. The user approves each
// run on a card; the approval itself reaches main only from the app window,
// never over the bridge.

// Below the shortest MCP tool-call limit a harness enforces (Codex, about 60 s).
const DECISION_WAIT_MS = 45_000;
const STILL_WAITING = {
  status: 'waiting',
  message:
    'Still waiting for the user. Call this tool again with the same arguments to keep waiting.',
};

export interface SecretToolsHost {
  channel: SecretsChannel;
  interactions: Pick<SessionInteractions, 'openSecretCard' | 'findSecretCard'>;
  projectFolder: (appSessionId: string) => string | null;
  emit: (event: ServerEvent) => void;
}

/**
 * Who is calling: a chat in DROIDEX, or an agent outside it. The tools work
 * the same for both; the scope says where cards live and where runs happen.
 */
export interface SecretScope {
  owner: SecretOwner;
  openCard(key: string): SecretCard;
  findCard(key: string): SecretCard | undefined;
  /** The folder this run happens in. Its cwd must stay inside it. */
  runFolder(input: SecretRunInput): string;
  showRequest(request: Omit<SecretRequest, 'appSessionId'>): void;
  showRun(run: Omit<SecretRun, 'appSessionId'>): void;
  /** Ends this call's wait without ending the card, when the caller hangs up. */
  callSignal?: AbortSignal;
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
    .describe(`One of ${SECRET_SERVICES.join(', ')}.`),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe('One sentence the user sees: what you will do with it and why.'),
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
      const folder = host.projectFolder(chat);
      if (folder === null) throw new Error('Secret runs need a chat that has a project folder.');
      return folder;
    },
    showRequest: (request) => {
      host.emit({ type: 'secret.requested', request: { appSessionId: chat, ...request } });
    },
    showRun: (run) => {
      host.emit({ type: 'secret.run_requested', run: { appSessionId: chat, ...run } });
    },
  };
}

export function secretToolsFor(
  currentScope: () => SecretScope,
  channel: SecretsChannel,
  runInput: typeof secretRunInput | typeof outsideRunInput,
) {
  // Main's pending entry goes with the card, whoever ends it. A cancel that
  // fails means the desktop app is gone, and its entries with it.
  const cancel = (card: SecretCard): void => {
    void channel.request({ kind: 'cancel', requestId: card.requestId }).catch(() => undefined);
  };

  function openCard(scope: SecretScope, key: string): SecretCard {
    const card = scope.openCard(key);
    card.signal.addEventListener(
      'abort',
      () => {
        cancel(card);
      },
      { once: true },
    );
    return card;
  }

  // An open that failed here, a timeout above all, may still finish in main.
  function dropFailedOpen(card: SecretCard, error: unknown): never {
    card.close();
    cancel(card);
    throw error;
  }

  // An outside agent's call that closes ends its wait and its run too.
  function signalFor(scope: SecretScope, card: SecretCard): AbortSignal {
    return scope.callSignal ? AbortSignal.any([card.signal, scope.callSignal]) : card.signal;
  }

  function waitFor(scope: SecretScope, card: SecretCard) {
    return channel.waitForDecision(card.requestId, DECISION_WAIT_MS, signalFor(scope, card));
  }

  return [
    tool(
      'secret_request',
      'Ask the user for a token, API key or password. Never ask the user to paste a secret into the chat, and never read one from a file. The user pastes it into a DROIDEX card or picks a saved one; you get only its name, never the value. Use it with secret_run. Returns granted (with the name to use), declined, or waiting: then call again with the same name to keep waiting.',
      requestInput,
      safeTool(async (input: z.infer<z.ZodObject<typeof requestInput>>) => {
        const scope = currentScope();
        let card = scope.findCard(`request:${input.name}`);
        if (!card) {
          const label = plainText(input.label);
          if (!label) throw new Error('Give the secret a label the user can read.');
          card = openCard(scope, `request:${input.name}`);
          const service = serviceOf(input.service);
          const reason = plainText(input.reason);
          let opened;
          try {
            opened = await channel.request({
              kind: 'open-request',
              requestId: card.requestId,
              ...scope.owner,
              name: input.name,
              label,
              service,
              reason,
            });
          } catch (error) {
            dropFailedOpen(card, error);
          }
          if (opened.exists) {
            if (!card.isCurrent()) throw new Error('The turn was stopped before this finished.');
            card.close();
            return jsonResult({ status: 'granted', name: input.name });
          }
          if (!card.isCurrent()) throw new Error('The turn was stopped before this finished.');
          scope.showRequest({
            requestId: card.requestId,
            name: input.name,
            label,
            service,
            reason,
            saved: opened.saved,
          });
        }
        const decision = await waitFor(scope, card);
        if (decision === 'timeout') return jsonResult(STILL_WAITING);
        card.close();
        return jsonResult(
          decision.kind === 'granted'
            ? { status: 'granted', name: decision.name }
            : { status: 'declined' },
        );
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
          card = openCard(scope, key);
          const run = {
            requestId: card.requestId,
            argv: plan.argv,
            resolvedPath: plan.resolvedPath,
            secrets: plan.secrets,
            ...(plan.stdin ? { stdin: plan.stdin } : {}),
            cwd: plan.cwd,
          };
          try {
            await channel.request({ kind: 'open-run', ...scope.owner, ...run });
          } catch (error) {
            dropFailedOpen(card, error);
          }
          if (!card.isCurrent()) throw new Error('The turn was stopped before this finished.');
          scope.showRun({ ...run, warnings: plan.warnings });
        }
        const decision = await waitFor(scope, card);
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
            ...(await runSecretCommand(plan, values, signalFor(scope, card))),
          });
        } finally {
          card.close();
        }
      }),
    ),
    tool(
      'secret_list',
      'List the secrets saved in DROIDEX that secret_run can use: name, label, service and status. Never values.',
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

function serviceOf(value: string | undefined): SecretService {
  return SECRET_SERVICES.find((service) => service === value) ?? 'other';
}

// The agent's words go on a card as plain text: no control or format
// characters that could break the line or reorder what the user reads.
function plainText(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();
}

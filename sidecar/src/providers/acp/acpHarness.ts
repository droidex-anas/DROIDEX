import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  RequestError,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type InitializeResponse,
  type RequestPermissionRequest,
} from '@agentclientprotocol/sdk/unstable';
import { z } from 'zod';
import type { AcpRuntime, HarnessDefinition, ReasoningEffort } from '@droidex/protocol';
import { isReadOnlyBot } from '../../bot/botMcpServer.js';
import { childEnv } from '../../childEnv.js';
import { streamingInvocation } from '../../CliInstaller.js';
import { trimmedString } from '../../values.js';
import type { CheckoutFiles } from '../inertCheckout.js';
import type { ProviderOpenInput } from '../session.js';
import { AcpClient } from './acpClient.js';
import type { AcpEventsConfig } from './acpEvents.js';
import type { AcpProviderKind } from './acpForkSeed.js';
import type { AcpClientHandlers } from './acpSession.js';

const run = promisify(execFile);
const planRequestSchema = z.object({
  sessionId: z.string(),
  toolCallId: z.string(),
  planContent: z.string().nullish(),
});
export type PlanRequest = z.infer<typeof planRequestSchema>;

const VERSION = /\d+\.\d+\.\d+(?:[-+][\w.-]+)?/;

export type HarnessRole = Pick<ProviderOpenInput, 'projectRole' | 'botTools'>;

/** Whether a chat has a role in a Project or Bot, so that every step of it is DROIDEX's to decide. */
export const isGated = ({ projectRole, botTools }: HarnessRole): boolean =>
  projectRole !== undefined || botTools !== undefined;

/** Whether a chat only reads, whatever it is asked to do. */
export const isReadOnlyRole = ({ projectRole, botTools }: HarnessRole): boolean =>
  projectRole === 'rescue' || isReadOnlyBot(botTools);

/** What a process and its session start with, over what the definition says. */
export interface HarnessStart {
  launchArgs?: readonly string[];
  env?: Readonly<Record<string, string>>;
  /** Joins the definition's `_meta`. */
  sessionMeta?: Readonly<Record<string, unknown>>;
  minimumVersion?: string;
}

/** How a harness is made to ask DROIDEX, where its own settings or a role need more than its modes. */
export interface HarnessApprovals {
  /** With a role, the harness must ask before every step that acts. */
  start(role: HarnessRole): Promise<HarnessStart>;
  /** The request in the words the gates read, and whether DROIDEX's hook is why it came. */
  read(request: RequestPermissionRequest): { request: RequestPermissionRequest; raised?: boolean };
  /** Its own tools that keep a plan or run a helper, whose steps are asked about in turn. */
  innerTools: ReadonlySet<string>;
  /** Where it writes down the tools it is given, for one that has the agent read up on them. */
  toolGuides?: string;
  /** What in a checkout it would run by itself, for a harness that cannot leave that out. */
  actsByItself?: CheckoutFiles;
}

/** A harness the shared ACP provider runs, and the CLI it runs it with. */
export interface AcpHarness {
  provider: AcpProviderKind;
  definition: HarnessDefinition;
  runtime: AcpRuntime;
  executable: string;
  env?: Readonly<Record<string, string>> | undefined;
  approvals?: HarnessApprovals | undefined;
  /** The chat's own folder of instructions, for a harness that reads its guidance from one. */
  guidanceFolder?: string | undefined;
}

export const harnessEventsConfig = ({ provider, definition }: AcpHarness): AcpEventsConfig => ({
  provider,
  label: definition.name,
  messageId: ({ messageId }) => messageId ?? undefined,
  supportCompaction: true,
});

export function startedWith(
  harness: AcpHarness,
  { launchArgs, env, sessionMeta, minimumVersion }: HarnessStart,
): AcpHarness {
  const { definition, runtime } = harness;
  return {
    ...harness,
    env,
    definition: launchArgs ? { ...definition, cli: { ...definition.cli, launchArgs } } : definition,
    runtime: {
      ...runtime,
      minimumVersion: minimumVersion ?? runtime.minimumVersion,
      sessionMeta: sessionMeta ? { ...runtime.sessionMeta, ...sessionMeta } : runtime.sessionMeta,
    },
  };
}

export class HarnessUnsupportedError extends Error {
  constructor(
    { definition, runtime }: AcpHarness,
    readonly version: string | undefined,
  ) {
    super(
      `DROIDEX needs ${definition.name} ${String(runtime.minimumVersion)} or newer, and ${
        version ? `this is ${version}` : 'this one did not report its version'
      }. Update ${definition.name} in Settings.`,
    );
    this.name = 'HarnessUnsupportedError';
  }
}

export class HarnessSignInError extends Error {
  constructor({ name, signIn }: HarnessDefinition) {
    super(`Run \`${signIn.command}\` in the terminal to sign in to ${name}, then try again.`);
    this.name = 'HarnessSignInError';
  }
}

export function harnessError(definition: HarnessDefinition, error: unknown): Error {
  if (error instanceof RequestError && error.code === -32000)
    return new HarnessSignInError(definition);
  return error instanceof Error ? error : new Error(String(error));
}

/** What a session starts with that only a new process can change. */
export interface HarnessLaunch {
  cwd: string;
  effort?: ReasoningEffort | null | undefined;
  env?: Readonly<Record<string, string>> | undefined;
}

type HarnessClientHandlers = Pick<AcpClientHandlers, 'update' | 'permission'> & {
  leavePlan: (request: PlanRequest) => Promise<{ outcome: string }>;
  elicitation: (
    request: CreateElicitationRequest,
    signal: AbortSignal,
  ) => Promise<CreateElicitationResponse>;
};

/** For a client that runs no turn, so whatever is asked of the user is turned down. */
export const ASKS_NOTHING: HarnessClientHandlers = {
  update: () => undefined,
  permission: () => Promise.resolve({ outcome: { outcome: 'cancelled' } }),
  leavePlan: () => Promise.resolve({ outcome: 'cancelled' }),
  elicitation: () => Promise.resolve({ action: 'cancel' }),
};

export function createHarnessClient(
  { definition, runtime, executable, env: ownEnv, guidanceFolder }: AcpHarness,
  { cwd, effort, env }: HarnessLaunch,
  handlers: HarnessClientHandlers,
): AcpClient {
  const { launchEffort, planRequest, systemPrompt } = runtime;
  const cleared = new Set(runtime.clearedEnv);
  const invocation = streamingInvocation({
    command: executable,
    args: [
      ...(definition.cli.launchArgs ?? []),
      ...(launchEffort && effort && launchEffort.levels.includes(effort)
        ? [launchEffort.flag, effort]
        : []),
    ],
  });
  return new AcpClient({
    label: definition.name,
    cwd,
    command: invocation.command,
    args: invocation.args,
    env: {
      ...Object.fromEntries(Object.entries(childEnv()).filter(([name]) => !cleared.has(name))),
      ...env,
      ...ownEnv,
      ...(guidanceFolder && systemPrompt && 'foldersEnv' in systemPrompt
        ? {
            // The user's own folders stay in the list.
            [systemPrompt.foldersEnv]: [childEnv()[systemPrompt.foldersEnv], guidanceFolder]
              .filter(Boolean)
              .join(','),
          }
        : {}),
    },
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    filterJsonRpcStdout: true,
    clientCapabilities: {
      terminal: false,
      session: { compaction: {} },
      elicitation: { form: {} },
    },
    update: handlers.update,
    permission: handlers.permission,
    configureApp: (app) => {
      app.onRequest('elicitation/create', ({ params, signal }) =>
        handlers.elicitation(params, signal),
      );
      if (planRequest)
        app.onRequest(planRequest, planRequestSchema, ({ params }) => handlers.leavePlan(params));
    },
  });
}

export function harnessVersion({ agentInfo, _meta }: InitializeResponse): string | undefined {
  return agentInfo?.version ?? trimmedString(_meta?.agentVersion);
}

/** Refuses a version DROIDEX cannot control, then uses the login already on this machine. */
export async function acceptHarness(
  harness: AcpHarness,
  client: AcpClient,
  initialized: InitializeResponse,
  signal: AbortSignal,
): Promise<void> {
  const { definition, runtime } = harness;
  const version = harnessVersion(initialized);
  if (!meetsMinimum(version, runtime.minimumVersion))
    throw new HarnessUnsupportedError(harness, version);
  const offered = new Set((initialized.authMethods ?? []).map(({ id }) => id));
  const preferred = initialized._meta?.defaultAuthMethodId;
  const methods = runtime.storedLogins.filter((id) => offered.has(id));
  const methodId = methods.find((id) => id === preferred) ?? methods.at(0);
  if (!methodId) return;
  try {
    await client.connection.agent.request(
      'authenticate',
      { methodId },
      { cancellationSignal: signal, stopWaitingOnCancel: true },
    );
  } catch (error) {
    throw harnessError(definition, error);
  }
}

/** A CLI from before ACP exits on its arguments, so its version is asked for the plain way. */
export async function explainFailedStart(harness: AcpHarness, error: unknown): Promise<unknown> {
  if (!harness.runtime.minimumVersion || error instanceof RequestError) return error;
  const invocation = streamingInvocation({ command: harness.executable, args: ['--version'] });
  try {
    const { stdout } = await run(invocation.command, invocation.args, {
      env: childEnv(),
      timeout: 10_000,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });
    const version = VERSION.exec(stdout)?.[0];
    return version && !meetsMinimum(version, harness.runtime.minimumVersion)
      ? new HarnessUnsupportedError(harness, version)
      : error;
  } catch {
    return error;
  }
}

function meetsMinimum(version: string | undefined, minimum: string | null): boolean {
  if (minimum === null) return true;
  const release = version && /\d+\.\d+\.\d+/.exec(version)?.[0];
  return Boolean(release) && String(release).localeCompare(minimum, 'en', { numeric: true }) >= 0;
}

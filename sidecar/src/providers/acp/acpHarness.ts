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
import { childEnv } from '../../childEnv.js';
import { streamingInvocation } from '../../CliInstaller.js';
import { trimmedString } from '../../values.js';
import { AcpClient } from './acpClient.js';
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

/** For a harness that can take its approvals from another app's settings. */
export interface HarnessApprovals {
  /** What a session opens with, besides the definition's `_meta`, so that it asks anyway. */
  sessionMeta(): Promise<Record<string, unknown>>;
  /** The request as the harness alone would put it, when that is why it asks. */
  raised(request: RequestPermissionRequest): RequestPermissionRequest | undefined;
}

/** A harness the shared ACP provider runs, and the CLI it runs it with. */
export interface AcpHarness {
  provider: AcpProviderKind;
  definition: HarnessDefinition;
  runtime: AcpRuntime;
  executable: string;
  approvals?: HarnessApprovals | undefined;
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

export function createHarnessClient(
  { definition, runtime, executable }: AcpHarness,
  { cwd, effort, env }: HarnessLaunch,
  handlers: Pick<AcpClientHandlers, 'update' | 'permission'> & {
    leavePlan: (request: PlanRequest) => Promise<{ outcome: string }>;
    elicitation: (
      request: CreateElicitationRequest,
      signal: AbortSignal,
    ) => Promise<CreateElicitationResponse>;
  },
): AcpClient {
  const { launchEffort, planRequest } = runtime;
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

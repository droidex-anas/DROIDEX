import type { DroidClient } from '@factory/droid-sdk/node';
import {
  DroidSession,
  type AddMcpServerResult,
  type AuthenticateMcpServerResult,
  type DroidStreamEvent,
  type InitializeSessionResponse,
  type ListMcpServersResult,
  type ListSkillsResult,
  type LoadSessionRequestParams,
  type LoadSessionResponse,
  type MessageOptions,
  type MissionFeature,
  type RemoveMcpServerResult,
  type RenameSessionResult,
  type ToggleMcpServerResult,
  type ToolInfo,
  type UpdateSessionSettingsResult,
} from '@factory/droid-sdk/node';

// The part of a Droid session's init result DROIDEX reads back.
export interface SessionInitResult {
  cwd?: string | undefined;
  session?:
    | {
        decompSessionType?: unknown;
        decompMissionId?: unknown;
        cwd?: unknown;
        title?: unknown;
        sessionTitle?: unknown;
        [key: string]: unknown;
      }
    | undefined;
  settings?:
    | {
        modelId?: string | undefined;
        reasoningEffort?: string | undefined;
        compactionModel?: string | undefined;
        compactionTokenLimit?: number | undefined;
        compactionTokenLimitPerModel?: Record<string, number> | undefined;
        interactionMode?: string | undefined;
        autonomyLevel?: string | undefined;
      }
    | undefined;
  mission?: { state?: string | undefined; features?: MissionFeature[] | undefined } | undefined;
}

type ResponseEnvelopeResult<Response> = Extract<Response, { result: unknown }>['result'];
type InitializeSessionResult = ResponseEnvelopeResult<InitializeSessionResponse>;
type LoadSessionResult = ResponseEnvelopeResult<LoadSessionResponse>;
type CompactSessionResult = ResponseEnvelopeResult<
  Awaited<ReturnType<DroidClient['compactSession']>>
>;
type ForkSessionResult = ResponseEnvelopeResult<Awaited<ReturnType<DroidClient['forkSession']>>>;
type ExecuteRewindResult = ResponseEnvelopeResult<
  Awaited<ReturnType<DroidClient['executeRewind']>>
>;
type ListMcpToolsResult = ResponseEnvelopeResult<Awaited<ReturnType<DroidClient['listMcpTools']>>>;
type ListCommandsResult = ResponseEnvelopeResult<Awaited<ReturnType<DroidClient['listCommands']>>>;

export type RuntimeSessionInit = SessionInitResult &
  (InitializeSessionResult | LoadSessionResult) & {
    settings: DroidSession['settings'];
    availableModels?: readonly Record<string, unknown>[];
    worktree?: { path?: string } | undefined;
  };

// DROIDEX owns reopening a replacement session, so mutation methods use the
// low-level client result rather than DroidSession's in-process replacement.
export interface FactorySession {
  readonly sessionId: string;
  readonly initResult: RuntimeSessionInit;
  stream(
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
  updateSettings(
    params: Parameters<DroidClient['updateSessionSettings']>[0],
  ): Promise<UpdateSessionSettingsResult>;
  enterSpecMode(
    params?: Parameters<DroidSession['enterSpecMode']>[0],
  ): ReturnType<DroidSession['enterSpecMode']>;
  compactSession(
    params?: Parameters<DroidClient['compactSession']>[0],
  ): Promise<CompactSessionResult | undefined>;
  onNotification(
    callback: (notification: Record<string, unknown>) => void,
    filter?: { type?: string },
  ): () => void;
  getContextStats(): ReturnType<DroidSession['getContextStats']>;
  forkSession(params?: Parameters<DroidClient['forkSession']>[0]): Promise<ForkSessionResult>;
  renameSession(params: Parameters<DroidClient['renameSession']>[0]): Promise<RenameSessionResult>;
  executeRewind(params: Parameters<DroidClient['executeRewind']>[0]): Promise<ExecuteRewindResult>;
  listSkills(params?: Parameters<DroidClient['listSkills']>[0]): Promise<ListSkillsResult>;
  listCommands(): Promise<ListCommandsResult>;
  listMcpServers(): Promise<ListMcpServersResult>;
  listMcpTools(): Promise<ListMcpToolsResult>;
  listTools(): Promise<ToolInfo[]>;
  addMcpServer(params: Parameters<DroidClient['addMcpServer']>[0]): Promise<AddMcpServerResult>;
  removeMcpServer(
    params: Parameters<DroidClient['removeMcpServer']>[0],
  ): Promise<RemoveMcpServerResult>;
  toggleMcpServer(
    params: Parameters<DroidClient['toggleMcpServer']>[0],
  ): Promise<ToggleMcpServerResult>;
  authenticateMcpServer(
    params: Parameters<DroidClient['authenticateMcpServer']>[0],
  ): Promise<unknown>;
}

export class RuntimeDroidSession implements FactorySession {
  private readonly sdkSession: DroidSession;

  constructor(
    private readonly client: DroidClient,
    sessionId: string,
    readonly initResult: RuntimeSessionInit,
    loadParams: LoadSessionRequestParams,
    cwd?: string,
    private readonly onClose?: () => void,
  ) {
    this.sdkSession = new DroidSession(
      client,
      sessionId,
      {
        settings: initResult.settings,
        cwd: initResult.worktree?.path ?? cwd,
      },
      { loadParams },
    );
  }

  get sessionId(): string {
    return this.sdkSession.id;
  }

  stream(
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined> {
    return this.sdkSession.stream(prompt, options);
  }

  interrupt(): Promise<void> {
    return this.sdkSession.interrupt();
  }

  async close(): Promise<void> {
    this.onClose?.();
    await this.sdkSession.close();
  }

  updateSettings(
    params: Parameters<DroidClient['updateSessionSettings']>[0],
  ): Promise<UpdateSessionSettingsResult> {
    return this.sdkSession.updateSettings(params);
  }

  enterSpecMode(
    params?: Parameters<DroidSession['enterSpecMode']>[0],
  ): ReturnType<DroidSession['enterSpecMode']> {
    return this.sdkSession.enterSpecMode(params);
  }

  onNotification(
    callback: (notification: Record<string, unknown>) => void,
    filter?: { type?: string },
  ): () => void {
    return this.sdkSession.onNotification(callback, filter);
  }

  getContextStats(): ReturnType<DroidSession['getContextStats']> {
    return this.sdkSession.getContextStats();
  }

  async compactSession(
    params: Parameters<DroidClient['compactSession']>[0] = {},
  ): Promise<CompactSessionResult | undefined> {
    return successResult<CompactSessionResult | undefined>(
      await this.client.compactSession(params),
    );
  }

  async forkSession(
    params: Parameters<DroidClient['forkSession']>[0] = {},
  ): Promise<ForkSessionResult> {
    return successResult<ForkSessionResult>(await this.client.forkSession(params));
  }

  async renameSession(
    params: Parameters<DroidClient['renameSession']>[0],
  ): Promise<RenameSessionResult> {
    return successResult<RenameSessionResult>(await this.client.renameSession(params));
  }

  async executeRewind(
    params: Parameters<DroidClient['executeRewind']>[0],
  ): Promise<ExecuteRewindResult> {
    return successResult<ExecuteRewindResult>(await this.client.executeRewind(params));
  }

  async listSkills(params?: Parameters<DroidClient['listSkills']>[0]): Promise<ListSkillsResult> {
    return successResult<ListSkillsResult>(await this.client.listSkills(params));
  }

  async listCommands(): Promise<ListCommandsResult> {
    return successResult<ListCommandsResult>(await this.client.listCommands());
  }

  async listMcpServers(): Promise<ListMcpServersResult> {
    return successResult<ListMcpServersResult>(await this.client.listMcpServers());
  }

  async listMcpTools(): Promise<ListMcpToolsResult> {
    return successResult<ListMcpToolsResult>(await this.client.listMcpTools());
  }

  listTools(): Promise<ToolInfo[]> {
    return this.sdkSession.listTools();
  }

  async addMcpServer(
    params: Parameters<DroidClient['addMcpServer']>[0],
  ): Promise<AddMcpServerResult> {
    return successResult<AddMcpServerResult>(await this.client.addMcpServer(params));
  }

  async removeMcpServer(
    params: Parameters<DroidClient['removeMcpServer']>[0],
  ): Promise<RemoveMcpServerResult> {
    return successResult<RemoveMcpServerResult>(await this.client.removeMcpServer(params));
  }

  async toggleMcpServer(
    params: Parameters<DroidClient['toggleMcpServer']>[0],
  ): Promise<ToggleMcpServerResult> {
    return successResult<ToggleMcpServerResult>(await this.client.toggleMcpServer(params));
  }

  async authenticateMcpServer(
    params: Parameters<DroidClient['authenticateMcpServer']>[0],
  ): Promise<AuthenticateMcpServerResult> {
    return successResult<AuthenticateMcpServerResult>(
      await this.client.authenticateMcpServer(params),
    );
  }
}

// The SDK response union cannot infer the success payload through its error
// branch, so callers name the payload type explicitly.
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- SDK response unions infer through the explicit payload type
export function successResult<Result>(response: object): Result {
  if (!hasResult<Result>(response))
    throw new Error('Droid returned an error response without a result.');
  return response.result;
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the guard payload type is supplied by the caller
function hasResult<Result>(response: object): response is { result: Result } {
  return 'result' in response && response.result !== undefined;
}

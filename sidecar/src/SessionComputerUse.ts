import { agentName } from '@droidex/protocol';
import type {
  ComputerUseCommand,
  ComputerUsePictureEvent,
  ServerEvent,
  SessionSummary,
} from '@droidex/protocol';
import { ComputerUse } from './computerUse/ComputerUse.js';
import type { AgentDesktopFiles } from './computerUse/agentDesktop.js';
import type { ProviderInteractions } from './providers/interactions.js';
import { harnessNames } from './providers/harnessNames.js';

type PictureCommand = Extract<ComputerUseCommand, { type: 'computerUse.picture' }>;
type SettingsCommand = Exclude<ComputerUseCommand, PictureCommand>;

export interface SessionComputerUseDependencies {
  emit: (event: ServerEvent) => void;
  interactionsFor: (appSessionId: string) => ProviderInteractions;
  summary: (appSessionId: string) => SessionSummary | undefined;
  liveSummaries: () => SessionSummary[];
  /** A question about an app no longer holds its chat's runtime. */
  released: () => void;
  /** Shows a changed setting in the chat it was changed from. */
  showSetting: (appSessionId: string, text: string) => Promise<void>;
}

/** Computer use for the chats: whose cursor it is, what the user said about an app, and Settings. */
export class SessionComputerUse {
  /** Absent where DROIDEX ships no agent-desktop, such as a sidecar with no app around it. */
  readonly tool?: ComputerUse;
  /** What the user said last, once followed: a later message always wins over an earlier one. */
  private followed = Promise.resolve();

  constructor(
    files: AgentDesktopFiles | undefined,
    private readonly d: SessionComputerUseDependencies,
  ) {
    if (!files) return;
    this.tool = new ComputerUse(files, {
      interactionsFor: (id) => d.interactionsFor(id),
      agentName: (id) => this.agentName(id),
      isBotChat: (id) => d.summary(id)?.botTools !== undefined,
      changed: () => {
        this.emitApps();
      },
      released: () => {
        d.released();
      },
    });
  }

  handle(cmd: SettingsCommand): Promise<void> | void {
    switch (cmd.type) {
      case 'computerUse.list':
        this.emitApps();
        return;
      case 'computerUse.listInstalled':
        return this.emitInstalled();
      case 'computerUse.setLevel':
        return this.tool?.setLevel(cmd.app);
      case 'computerUse.setOthers':
        return this.tool?.setOthers(cmd.level);
      case 'computerUse.setCursor':
        return this.tool?.setCursor(cmd.cursor);
      case 'computerUse.dismiss':
        this.tool?.dismiss(cmd.bundleId);
    }
  }

  async picture({ appSessionId, app }: PictureCommand): Promise<ComputerUsePictureEvent> {
    return {
      type: 'computerUse.picture',
      appSessionId,
      app,
      agent: this.agentName(appSessionId),
      ...((await this.tool?.picture(appSessionId, app)) ?? { picture: null }),
    };
  }

  /** Follows what the user typed in a chat, and shows there what it changed. */
  followUser(appSessionId: string, message: string): void {
    this.follow(message, (change) => this.d.showSetting(appSessionId, change));
  }

  /** Saves what the user's own message says about using an app from now on, and passes on each change to show. */
  follow(message: string, show: (change: string) => Promise<void>): void {
    const follow = async () => {
      const changes = await this.tool?.heardUser(message).catch((error: unknown) => {
        console.error('Could not save what the user said about using an app:', error);
        return ['Could not save that. You can change it in Settings > Computer use.'];
      });
      for (const change of changes ?? []) await show(change);
    };
    this.followed = this.followed.then(follow).catch((error: unknown) => {
      console.error('Could not show what changed about using an app:', error);
    });
  }

  /** What a chat's agent is called beside its cursor. */
  private agentName(appSessionId: string): string {
    const chat = this.d.summary(appSessionId);
    if (!chat) return 'Agent';
    return agentName(chat, this.d.liveSummaries(), harnessNames[chat.provider]);
  }

  private emitApps(): void {
    if (this.tool) this.d.emit(this.tool.apps());
  }

  private async emitInstalled(): Promise<void> {
    if (this.tool) this.d.emit(await this.tool.installed());
  }
}

import type { PermissionMode, Query } from '@anthropic-ai/claude-agent-sdk';

import type { Autonomy } from '@droidex/protocol';
import { SessionAutonomy } from '../sessionAutonomy.js';
import { claudePermissionMode } from './claudePermissions.js';

const PERMISSION_MODES: readonly PermissionMode[] = [
  'plan',
  'default',
  'acceptEdits',
  'auto',
  'bypassPermissions',
];

// Spec and autonomy share the CLI's permission mode, so they have one writer.
const AUTO_NOTICE =
  'Auto permissions are unavailable in this Claude Code session; approvals still ask.';
const BYPASS_NOTICE =
  'Full access is turned off in your Claude Code settings, so this chat allows edits and asks before other tools.';

export class ClaudePermissionModes {
  private autoSupported = false;
  /** Claude Code settings can disable bypassPermissions; Full access then runs as acceptEdits. */
  private bypassRefused = false;
  private pendingNotice: string | undefined;
  private readonly reportedNotices = new Set<string>();
  private readonly autonomy: SessionAutonomy;
  private nativeMode: PermissionMode;
  private latestPlanning: boolean;
  private query?: Pick<Query, 'setPermissionMode'>;

  constructor(
    autonomy: Autonomy,
    public planning: boolean,
    private readonly requireOpen: () => void,
    interrupt: () => Promise<void>,
    close: () => Promise<void>,
  ) {
    this.latestPlanning = planning;
    this.nativeMode = this.mode(autonomy, planning);
    this.autonomy = new SessionAutonomy(autonomy, {
      write: async () => {
        if (!this.query) throw new Error('Claude permission modes are not initialized.');
        const level = this.autonomy.latestAutonomy;
        const planning = this.latestPlanning;
        let mode = this.mode(level, planning);
        if (mode !== this.nativeMode || level !== this.autonomy.selection)
          mode = await this.apply(this.query, mode);
        this.requireOpen();
        this.nativeMode = mode;
        this.planning = planning;
        this.noteFallback();
        return level;
      },
      isApplied: () =>
        this.nativeMode === this.mode(this.autonomy.latestAutonomy, this.latestPlanning),
      isUnsafe: () =>
        PERMISSION_MODES.indexOf(this.nativeMode) >
        PERMISSION_MODES.indexOf(this.mode(this.autonomy.latestAutonomy, this.latestPlanning)),
      interrupt,
      close,
      requireOpen,
    });
  }

  async initialize(query: Pick<Query, 'setPermissionMode'>): Promise<void> {
    this.query = query;
    try {
      await query.setPermissionMode('auto');
      this.requireOpen();
      this.autoSupported = true;
    } catch {
      // A rejected capability probe is recoverable only while the CLI is live.
      this.requireOpen();
    }
    const level = this.autonomy.latestAutonomy;
    const planning = this.latestPlanning;
    const mode = await this.apply(query, this.mode(level, planning));
    this.requireOpen();
    this.nativeMode = mode;
    this.planning = planning;
    this.autonomy.confirm(level);
    this.noteFallback();
  }

  async change(
    initialized: Promise<void>,
    next: { autonomy?: Autonomy; planning?: boolean },
  ): Promise<void> {
    if (next.autonomy !== undefined) this.autonomy.latestAutonomy = next.autonomy;
    if (next.planning !== undefined) this.latestPlanning = next.planning;
    await initialized;
    this.requireOpen();
    await this.autonomy.synchronize();
    this.noteFallback();
  }

  async startTurn<T>(start: () => T): Promise<T> {
    while (!this.autonomy.isApplied) await this.autonomy.synchronize();
    this.autonomy.requireOpen();
    // A new choice cannot arrive between this check and enqueueing the prompt.
    return start();
  }

  selection(): Autonomy {
    return this.autonomy.selection;
  }

  /** The level tool approvals follow: bypass refused by settings approves edits only. */
  approvalAutonomy(): Autonomy {
    const level = this.selection();
    return (level === 'high' || level === 'bypass') && this.bypassRefused ? 'low' : level;
  }

  takeNotice(): string | undefined {
    const notice = this.pendingNotice;
    this.pendingNotice = undefined;
    if (notice) this.reportedNotices.add(notice);
    return notice;
  }

  private mode(autonomy: Autonomy, planning: boolean): PermissionMode {
    if (planning) return 'plan';
    if (autonomy === 'medium' && !this.autoSupported) return 'default';
    if ((autonomy === 'high' || autonomy === 'bypass') && this.bypassRefused) return 'acceptEdits';
    return claudePermissionMode(autonomy);
  }

  /** Sets the mode, falling back to acceptEdits when the CLI refuses bypassPermissions. */
  private async apply(
    query: Pick<Query, 'setPermissionMode'>,
    mode: PermissionMode,
  ): Promise<PermissionMode> {
    try {
      await query.setPermissionMode(mode);
      return mode;
    } catch (error) {
      if (mode !== 'bypassPermissions') throw error;
      this.requireOpen();
      this.bypassRefused = true;
      await query.setPermissionMode('acceptEdits');
      return 'acceptEdits';
    }
  }

  private noteFallback(): void {
    const level = this.selection();
    let notice: string | undefined;
    if (!this.planning && level === 'medium' && !this.autoSupported) notice = AUTO_NOTICE;
    if (!this.planning && (level === 'high' || level === 'bypass') && this.bypassRefused)
      notice = BYPASS_NOTICE;
    this.pendingNotice = notice && !this.reportedNotices.has(notice) ? notice : undefined;
  }
}

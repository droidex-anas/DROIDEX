import type { ModelInfo, ProviderStatus, SkillInfo, ProviderKind } from '@droidex/protocol';

// Readiness comes back as soon as the CLI answers. A catalog that takes longer
// follows through `publishItems` from the same process, each call carrying
// every row known so far.
export type ProviderProbe = (
  signal: AbortSignal,
  publishItems: (items: SkillInfo[]) => void,
  publishModels?: (models: ModelInfo[]) => void,
) => Promise<ProviderStatus>;
export type ProviderProbeMap = ReadonlyMap<ProviderKind, ProviderProbe>;

// A harness that pins $HOME to a temp directory probes nothing: a real probe
// starts the provider's CLI, which writes under that directory and keeps
// writing after the harness has removed it.
export const NO_PROVIDER_PROBES: ProviderProbeMap = new Map();

// Claude Code and Codex start and list their models without a sign-in, since
// their own config may name a gateway, so ready alone does not mean signed in:
// one that is names its account.
export function isSignedIn(status: ProviderStatus | undefined): boolean {
  if (status?.readiness !== 'ready') return false;
  const namesAccount = status.provider === 'claude' || status.provider === 'codex';
  return !namesAccount || status.accountLabel !== undefined;
}

// One bounded piece of startup work. `schedule` arms the timer; `request` marks
// that the work is actually needed, so a timer can be owned at connect without
// promising that its expensive callback will run.
export class DeferredStartupWork {
  private timer?: NodeJS.Timeout;
  private requested = false;

  constructor(private readonly work: () => void) {}

  schedule(delayMs: number, requested = false): void {
    this.cancel();
    this.requested = requested;
    const timer = setTimeout(() => {
      if (this.timer !== timer) return;
      this.timer = undefined;
      if (this.requested) this.work();
    }, delayMs);
    timer.unref();
    this.timer = timer;
  }

  request(): void {
    this.requested = true;
  }

  get pending(): boolean {
    return this.timer !== undefined;
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.requested = false;
  }
}

// Harness readiness costs a CLI process to learn, so startup discovery waits
// for the first chat to settle and remembers what it learns. A reconnect only
// looks for providers that still have no answer; explicit refresh always asks
// every provider again. One round runs at a time, a refresh during it queues
// one fresh round, and each answer is announced as it lands.
export class ProviderProbes {
  private readonly latest = new Map<ProviderKind, ProviderStatus>();
  private readonly startupWork = new DeferredStartupWork(() => {
    void this.requestRound(true);
  });
  private inFlight?: Promise<void>;
  /** The newest check of each provider still being asked, which can end long before its siblings'. */
  private readonly checks = new Map<ProviderKind, Promise<void>>();
  private queued?: Promise<void>;
  // The live round's controller, kept past its answers: a probe's catalog can
  // still be streaming from its process, and shutdown has to reach it.
  private abort?: AbortController;
  private generation = 0;
  private closed = false;

  constructor(
    private readonly probes: ProviderProbeMap,
    // Called when a provider's probe answers, and again as its catalog rows arrive.
    private readonly onStatus: (provider: ProviderKind) => void = () => undefined,
  ) {}

  // The last answer, or undefined while a provider has not been probed yet —
  // which the picker reads as "still checking".
  status(provider: ProviderKind): ProviderStatus | undefined {
    return this.latest.get(provider);
  }

  /**
   * Resolves once this provider is known to be signed in, or a check has ended
   * without that. The user may have signed in since the last answer, so any
   * other answer is asked for again.
   */
  async whenChecked(provider: ProviderKind): Promise<void> {
    if (isSignedIn(this.latest.get(provider))) return;
    if (!this.inFlight && !this.latest.has(provider)) void this.requestRound(true);
    const probe = this.probes.get(provider);
    if (!probe || !this.abort) return;
    // Asked alone, so a catalog another provider is still streaming is not cut off.
    const check = this.checks.get(provider) ?? this.check(provider, probe, this.abort.signal);
    await check.catch(() => undefined);
  }

  // Startup discovery must not race the first chat. When it fires it runs
  // truthful full probes only for providers that have no answer yet, unlike explicit refresh.
  scheduleStartup(delayMs: number): void {
    if (this.closed || this.probes.size === 0) return;
    this.startupWork.schedule(delayMs, true);
  }

  // An explicit refresh supersedes passive startup scheduling.
  refresh(): Promise<void> {
    this.startupWork.cancel();
    return this.requestRound(false);
  }

  private requestRound(startup: boolean): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.queued) return this.queued;
    if (!this.inFlight) return this.startRound(startup);
    // A full round already running is stronger than passive discovery. An
    // explicit refresh still earns one fresh round because the live answer may
    // predate the install or sign-in that made the user ask again.
    if (startup) return Promise.resolve();
    const queued = this.inFlight.then(() => {
      // Shutdown drops the queued round.
      if (this.queued !== queued) return;
      this.queued = undefined;
      return this.startRound();
    });
    this.queued = queued;
    return queued;
  }

  private startRound(startup = false): Promise<void> {
    const probes = [...this.probes].flatMap(([provider, probe]) =>
      startup && this.latest.has(provider) ? [] : [[provider, probe] as const],
    );
    if (probes.length === 0) return Promise.resolve();
    // A new round supersedes whatever the last one is still streaming.
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.generation += 1;
    const checks = probes.map(([provider, probe]) => this.check(provider, probe, abort.signal));
    // Settled, not all: a provider whose probe rejects must not end the round
    // for its siblings or clear `inFlight` while they are still running.
    const round = Promise.allSettled(checks)
      .then(() => undefined)
      .finally(() => {
        if (this.inFlight === round) this.inFlight = undefined;
      });
    this.inFlight = round;
    return round;
  }

  private check(provider: ProviderKind, probe: ProviderProbe, signal: AbortSignal): Promise<void> {
    const check = this.ask(provider, probe, signal).finally(() => {
      if (this.checks.get(provider) === check) this.checks.delete(provider);
    });
    this.checks.set(provider, check);
    return check;
  }

  private async ask(
    provider: ProviderKind,
    probe: ProviderProbe,
    signal: AbortSignal,
  ): Promise<void> {
    const { generation } = this;
    let status: ProviderStatus | undefined;
    let items: SkillInfo[] | undefined;
    let models: ModelInfo[] | undefined;
    const publishItems = (rows: SkillInfo[]): void => {
      if (generation !== this.generation) return;
      items = rows;
      // Rows that beat the status ride on it when it lands.
      if (!status) return;
      status = { ...status, items: rows };
      this.latest.set(provider, status);
      this.onStatus(provider);
    };
    const publishModels = (rows: ModelInfo[]): void => {
      if (generation !== this.generation) return;
      models = rows;
      if (!status) return;
      status = { ...status, models: rows };
      this.latest.set(provider, status);
      this.onStatus(provider);
    };
    const answered = await probe(signal, publishItems, publishModels);
    if (generation !== this.generation) return;
    status = {
      ...answered,
      ...(items ? { items } : {}),
      ...(models ? { models } : {}),
    };
    this.latest.set(provider, status);
    this.onStatus(provider);
  }

  // Shutdown: a probe still waiting on a CLI, or still streaming its catalog,
  // must not hold the process open or publish after cancellation.
  cancel(): void {
    this.closed = true;
    this.startupWork.cancel();
    this.generation += 1;
    this.abort?.abort();
    this.abort = undefined;
    this.queued = undefined;
  }
}

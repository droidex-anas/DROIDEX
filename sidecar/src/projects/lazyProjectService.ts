import type { ProjectService } from './ProjectService.js';

interface LazyProjectServiceOptions {
  open: () => Promise<ProjectService>;
  onOpenError: (error: unknown) => void;
  onHistoryError: (error: unknown) => void;
  isShuttingDown: () => boolean;
}

/** Opens Projects at first use and starts its delivery queues exactly once history is ready. */
export class LazyProjectService {
  private service: ProjectService | undefined;
  private readyPromise: Promise<ProjectService> | null = null;
  private historyReady: Promise<void> | null = null;
  private historyWiredFor: ProjectService | null = null;

  constructor(private readonly options: LazyProjectServiceOptions) {}

  get current(): ProjectService | undefined {
    return this.service;
  }

  get ready(): Promise<ProjectService> | null {
    return this.readyPromise;
  }

  load(): Promise<ProjectService> {
    if (!this.readyPromise) {
      const opening = this.options.open().then((service) => {
        this.service = service;
        if (this.options.isShuttingDown()) {
          service.close();
          return service;
        }
        this.wireHistory(service);
        return service;
      });
      this.readyPromise = opening;
      void opening.catch((error: unknown) => {
        if (this.readyPromise === opening) this.readyPromise = null;
        this.options.onOpenError(error);
      });
    }
    return this.readyPromise;
  }

  startHistoryReady(historyReady: Promise<void>): void {
    if (this.historyReady) throw new Error('Project history readiness is already wired.');
    this.historyReady = historyReady;
    void historyReady.catch(() => undefined);
    if (this.service) this.wireHistory(this.service);
  }

  private wireHistory(service: ProjectService): void {
    if (!this.historyReady || this.historyWiredFor === service) return;
    this.historyWiredFor = service;
    void this.historyReady.then(
      () => {
        try {
          service.historyReady();
        } catch (error) {
          this.options.onHistoryError(error);
        }
      },
      (error: unknown) => {
        this.options.onHistoryError(error);
      },
    );
  }
}

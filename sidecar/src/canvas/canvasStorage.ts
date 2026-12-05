import { existsSync } from 'node:fs';

import type { CanvasBuilds } from './CanvasBuilds.js';
import type { CanvasWorkspace } from './CanvasWorkspace.js';
import type { CanvasScopes } from './canvasScopes.js';

export interface CanvasStorage {
  builds: CanvasBuilds;
  workspaceReady: Promise<CanvasWorkspace>;
}

interface CanvasStorageLoaderOptions {
  directory: string;
  scopes: CanvasScopes;
  isChatKnown: (appSessionId: string) => boolean;
  isShuttingDown: () => boolean;
}

/** Owns the canvas storage singleton and the synchronous workspace leases read from. */
export class CanvasStorageLoader {
  private storage: Promise<CanvasStorage> | null = null;
  private currentWorkspace: CanvasWorkspace | undefined;

  constructor(private readonly options: CanvasStorageLoaderOptions) {}

  get workspace(): CanvasWorkspace | undefined {
    return this.currentWorkspace;
  }

  async openPersisted(): Promise<void> {
    if (!existsSync(this.options.directory)) return;
    await this.load();
  }

  /** Shutdown close for storage boot opened before the full command subsystem. */
  async closeOpen(): Promise<void> {
    await this.storage?.catch(() => undefined);
    const workspace = this.currentWorkspace;
    if (!workspace) return;
    this.currentWorkspace = undefined;
    await workspace.close();
  }

  load(): Promise<CanvasStorage> {
    if (!this.storage) {
      const opening = this.open();
      this.storage = opening;
      void opening.catch(() => {
        if (this.storage === opening) this.storage = null;
      });
    }
    return this.storage;
  }

  private async open(): Promise<CanvasStorage> {
    const [buildsModule, workspaceModule] = await Promise.all([
      import('./CanvasBuilds.js'),
      import('./CanvasWorkspace.js'),
    ]);
    // Builds are projected into every frame the workspace hands out, so the
    // registry exists before the workspace that reads it.
    const builds = new buildsModule.CanvasBuilds();
    const workspaceReady = workspaceModule.CanvasWorkspace.open(this.options.directory, builds, {
      isScopeActive: (scopeId) => this.options.scopes.isScopeActive(scopeId),
      bindScopeCanvas: (scopeId, canvasId) => {
        this.options.scopes.bindScopeCanvas(scopeId, canvasId);
      },
      isChatKnown: this.options.isChatKnown,
    }).then((workspace) => {
      if (this.options.isShuttingDown()) void workspace.close();
      this.currentWorkspace = workspace;
      return workspace;
    });
    await workspaceReady;
    return { builds, workspaceReady };
  }
}

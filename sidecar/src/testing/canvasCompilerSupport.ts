import { EventEmitter } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import type { TestContext } from 'node:test';
import workerThreads from 'node:worker_threads';
import type { CompilerRequest, DesignCompileInput } from '../canvas/compiler.js';
import { AUTO_DESIGN_SYSTEM_REF } from '../canvas/designSystems.js';
import type { SourceFiles } from '@droidex/protocol';

/**
 * One design's compile request under Auto, which is authored in code on the
 * shared primitives, so it does not change when DROIDEX is exported again.
 * Auto is never checked against a kit: a suite that needs the kit rule names its kit.
 */
export function compileInput(
  files: SourceFiles,
  designSystemAdherence: DesignCompileInput['designSystemAdherence'] = 'off',
): DesignCompileInput {
  return {
    kind: 'design',
    designId: 'design-1',
    revisionId: 'revision-1',
    generation: 1,
    files,
    designSystem: { ...AUTO_DESIGN_SYSTEM_REF, mode: 'dark' },
    designSystemAdherence,
  };
}

/** Replies, a `terminate()` call and the thread's exit are independent events. */
export class ControlledCompilerThread extends EventEmitter {
  readonly requests: CompilerRequest[] = [];
  terminated = false;
  exited = false;

  postMessage(request: CompilerRequest): void {
    this.requests.push(request);
  }

  terminate(): Promise<number> {
    this.terminated = true;
    if (this.exited) return Promise.resolve(0);
    return new Promise((resolve) => this.once('exit', resolve));
  }

  exit(): void {
    if (this.exited) return;
    this.exited = true;
    this.emit('exit', 0);
  }
}

export function mockCompilerThreads(t: TestContext): ControlledCompilerThread[] {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const threads: ControlledCompilerThread[] = [];
  // Constructed with `new`, so it returns the thread rather than using `this`.
  function startThread(): ControlledCompilerThread {
    const thread = new ControlledCompilerThread();
    threads.push(thread);
    return thread;
  }
  const start = t.mock.method(
    workerThreads,
    'Worker',
    startThread as unknown as typeof workerThreads.Worker,
  );
  syncBuiltinESMExports();
  t.after(() => {
    for (const thread of threads) thread.exit();
    start.mock.restore();
    syncBuiltinESMExports();
  });
  return threads;
}

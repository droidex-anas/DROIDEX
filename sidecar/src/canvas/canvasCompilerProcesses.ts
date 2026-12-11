// The compiler threads a build registry owns. One invariant lives here: a
// slot's compiler is started on that slot's first build, ended at most once, and
// every termination already started is awaited before the registry closes.
//
// It is kept apart from the slot scheduler on purpose. Scheduling is about which
// design builds next; this is about a compiler thread's life, which outlives the
// build that ended it and keeps that slot occupied until termination settles.

import { CompilerWorker, type CompiledDesign, type DesignCompileInput } from './compiler.js';

/** The compiler surface one slot drives. A slot's own thread, never shared. */
export interface DesignCompiler {
  compile(input: DesignCompileInput, signal: AbortSignal): Promise<CompiledDesign>;
  terminate(): Promise<void>;
}

/** The one field this owner touches on a slot. */
interface CompilerHolder {
  compiler: DesignCompiler | null;
}

export class CompilerProcesses {
  private readonly ending = new Map<CompilerHolder, Promise<void>>();

  constructor(
    private readonly start: () => DesignCompiler = () => new CompilerWorker(),
    private readonly onExit: () => void = () => undefined,
  ) {}

  /** This slot's compiler, started on its first build and after one is ended. */
  of(slot: CompilerHolder): DesignCompiler {
    slot.compiler ??= this.start();
    return slot.compiler;
  }

  isEnding(slot: CompilerHolder): boolean {
    return this.ending.has(slot);
  }

  /**
   * Ends one slot's compiler for good, so its next build starts a fresh one. A
   * compiler that is wedged inside the bundler reads no signal, which is why an
   * overdue build ends it rather than waiting for it.
   */
  end(slot: CompilerHolder): void {
    if (this.ending.has(slot)) return;
    const compiler = slot.compiler;
    if (!compiler) return;
    const ended = compiler
      .terminate()
      .catch((error: unknown) => {
        console.error('A Canvas compiler was not stopped cleanly:', error);
      })
      .then(() => {
        slot.compiler = null;
        this.ending.delete(slot);
        this.onExit();
      });
    this.ending.set(slot, ended);
  }

  /** Waits for every termination started so far, including an overdue build's. */
  async drain(): Promise<void> {
    while (this.ending.size > 0) await Promise.all(this.ending.values());
  }
}

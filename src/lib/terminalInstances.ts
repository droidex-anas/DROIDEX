import { terminalInstances } from './terminalInstanceRegistry';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import { resizeTerminal, subscribeTerminal, unsubscribeTerminal } from './desktop';
import type { TerminalDataChannel, TerminalSessionInfo } from './desktopContract';
import { closeTerminalForTab, ensureTerminalForTab } from './terminal';
import { createTerminalOutputPump } from './terminalOutputPump';
import { isTerminalTabShortcut } from './keyboardShortcuts';
import { TERMINAL_FONT_SIZE_BASE_PX } from './theme';

type TerminalStatus = 'starting' | 'running' | 'exited' | 'error';

interface TerminalInstanceState {
  terminalId: string | null;
  shellName: string;
  status: TerminalStatus;
  error: string;
  truncated: boolean;
}

export interface TerminalInstanceOptions {
  appSessionId: string;
  cwd: string;
  terminalId?: string;
}

export interface TerminalInstanceDeps {
  loadXterm: () => Promise<{ Terminal: typeof Terminal; FitAddon: typeof FitAddon }>;
  ensureTerminal: typeof ensureTerminalForTab;
  closeTerminal: typeof closeTerminalForTab;
  subscribe: typeof subscribeTerminal;
  unsubscribe: typeof unsubscribeTerminal;
  resize: typeof resizeTerminal;
  scheduleFrame: (callback: () => void) => number;
  cancelFrame: (id: number) => void;
}

export interface TerminalInstance {
  readonly tabId: string;
  readonly element: HTMLDivElement;
  getState(): TerminalInstanceState;
  subscribe(listener: () => void): () => void;
  attach(host: HTMLElement, options?: { focus?: boolean }): void;
  detach(): void;
  focus(): void;
  fit(): void;
  restart(): Promise<void>;
  copySelection(): string;
  clear(): void;
  reset(): void;
  setTheme(theme: Record<string, string>): void;
  setFontSize(size: number): void;
}

const XTERM_OPTIONS = {
  cursorBlink: true,
  cursorStyle: 'bar' as const,
  fontFamily: '"SFMono-Regular", "SF Mono", Menlo, Monaco, Consolas, "Liberation Mono", monospace',
  fontSize: TERMINAL_FONT_SIZE_BASE_PX,
  lineHeight: 1.25,
  scrollback: 5_000,
  smoothScrollDuration: 90,
  allowProposedApi: false,
};

const defaultDeps: TerminalInstanceDeps = {
  loadXterm: async () => {
    const [xterm, fit] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
    return { Terminal: xterm.Terminal, FitAddon: fit.FitAddon };
  },
  ensureTerminal: ensureTerminalForTab,
  closeTerminal: closeTerminalForTab,
  subscribe: subscribeTerminal,
  unsubscribe: unsubscribeTerminal,
  resize: resizeTerminal,
  scheduleFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (id) => {
    cancelAnimationFrame(id);
  },
};

export function acquireTerminalInstance(
  tabId: string,
  options: TerminalInstanceOptions,
  deps: TerminalInstanceDeps = defaultDeps,
): TerminalInstance {
  const existing = terminalInstances.get(tabId);
  if (existing) return existing;
  const instance = createInstance(tabId, options, deps);
  terminalInstances.set(tabId, instance);
  return instance;
}

function createInstance(
  tabId: string,
  options: TerminalInstanceOptions,
  deps: TerminalInstanceDeps,
): TerminalInstance & { dispose(): Promise<void> } {
  const doc = globalThis.document;
  const element = doc.createElement('div');
  element.className = 'h-full w-full';
  element.setAttribute('data-terminal-input', '');
  const listeners = new Set<() => void>();
  let state: TerminalInstanceState = {
    terminalId: options.terminalId ?? null,
    shellName: 'Terminal',
    status: 'starting',
    error: '',
    truncated: false,
  };
  let terminal: Terminal | null = null;
  let fitAddon: FitAddon | null = null;
  let channel: TerminalDataChannel | null = null;
  let unlisten: () => void = () => {
    /* no-op */
  };
  let disposed = false;
  let lastSize = { cols: 0, rows: 0 };
  let frame = 0;
  let restarting: Promise<void> | null = null;
  // Held until xterm is loaded: setTheme()/setFontSize() can be called from
  // the mount effect before the dynamic import resolves.
  let theme: Record<string, string> | null = null;
  let fontSize = XTERM_OPTIONS.fontSize;

  const setState = (patch: Partial<TerminalInstanceState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  const isHidden = () =>
    globalThis.document.visibilityState === 'hidden' ||
    !element.isConnected ||
    element.clientWidth < 8 ||
    element.clientHeight < 8;

  const pump = createTerminalOutputPump({
    write: (data) => terminal?.write(data),
    isHidden,
    scheduleFrame: deps.scheduleFrame,
    cancelFrame: deps.cancelFrame,
  });

  const onVisibility = () => {
    pump.reveal();
  };
  globalThis.document.addEventListener('visibilitychange', onVisibility);

  const applyFit = () => {
    frame = 0;
    if (disposed || !terminal || !fitAddon || isHidden()) return;
    fitAddon.fit();
    pump.reveal();
    const next = { cols: terminal.cols, rows: terminal.rows };
    if (state.terminalId && (next.cols !== lastSize.cols || next.rows !== lastSize.rows)) {
      lastSize = next;
      void deps.resize(state.terminalId, next.cols, next.rows);
    }
  };
  const scheduleFit = () => {
    if (!frame) frame = deps.scheduleFrame(applyFit);
  };

  const connect = async (existingId: string | undefined): Promise<void> => {
    if (disposed || !terminal) return;
    const info: TerminalSessionInfo = await deps.ensureTerminal(tabId, existingId, {
      appSessionId: options.appSessionId,
      cwd: options.cwd,
      cols: terminal.cols,
      rows: terminal.rows,
    });
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Disposal can occur while the PTY is being created.
    if (disposed) {
      if (info.id !== existingId) await deps.closeTerminal(tabId, info.id);
      return;
    }
    lastSize = { cols: 0, rows: 0 };
    setState({
      terminalId: info.id,
      shellName: info.shell.split(/[\\/]/).pop() ?? 'Terminal',
      status: 'running',
      error: '',
      truncated: false,
    });
    channel = deps.subscribe(info.id);
    if (!channel) {
      setState({ status: 'error', error: 'Terminal is only available in the desktop app.' });
      return;
    }
    unlisten = channel.onEvent((event) => {
      if (event.kind === 'data' || event.kind === 'replay') {
        pump.push(event.data);
        // Either side can trim: the sidecar replay buffer, or the local pump
        // while this tab is detached/hidden.
        if (!state.truncated && (event.truncated || pump.truncated)) setState({ truncated: true });
        return;
      }
      if (event.kind === 'error') {
        setState({ status: 'error', error: event.message });
        return;
      }
      const failed = event.exitCode !== 0;
      setState({
        status: failed ? 'error' : 'exited',
        error: failed ? `Shell exited with code ${String(event.exitCode ?? 'unknown')}.` : '',
      });
    });
    scheduleFit();
  };

  const disconnect = async () => {
    unlisten();
    unlisten = () => {
      /* no-op */
    };
    channel?.close();
    channel = null;
    if (state.terminalId) await deps.unsubscribe(state.terminalId);
  };

  const showError = (reason: unknown) => {
    if (disposed) return;
    setState({
      status: 'error',
      error: reason instanceof Error ? reason.message : String(reason),
    });
  };

  const initialize = async (existingId?: string) => {
    if (disposed) return;
    if (!terminal) {
      const { Terminal: xtermCtor, FitAddon: fitAddonCtor } = await deps.loadXterm();
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Disposal can occur during the module import.
      if (disposed) return;
      terminal = new xtermCtor({
        ...XTERM_OPTIONS,
        fontSize,
        ...(theme ? { theme } : {}),
      });
      fitAddon = new fitAddonCtor();
      terminal.loadAddon(fitAddon);
      terminal.attachCustomKeyEventHandler((event) => {
        if (!isTerminalTabShortcut(event)) return true;
        event.preventDefault();
        event.stopPropagation();
        return false;
      });
      terminal.open(element);
      terminal.onData((data) => channel?.postInput(data));
    }
    await connect(existingId);
  };

  // Initialization, restart, and disposal share one queue, including teardown.
  let lifecycle = initialize(options.terminalId).catch(showError);

  return {
    tabId,
    element,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    attach(host, options) {
      host.appendChild(element);
      applyFit();
      if (options?.focus !== false) terminal?.focus();
    },
    detach() {
      element.remove();
    },
    focus() {
      terminal?.focus();
    },
    fit: scheduleFit,
    restart() {
      if (restarting) return restarting;
      restarting = lifecycle
        .then(async () => {
          if (disposed) return;
          const previous = state.terminalId;
          await disconnect();
          if (previous) await deps.closeTerminal(tabId, previous);
          terminal?.reset();
          pump.reset();
          setState({ terminalId: null, status: 'starting', error: '', truncated: false });
          await initialize();
        })
        .catch(showError)
        .finally(() => {
          restarting = null;
        });
      lifecycle = restarting;
      return restarting;
    },
    copySelection: () => terminal?.getSelection() ?? '',
    clear: () => terminal?.clear(),
    reset: () => terminal?.reset(),
    setTheme(next) {
      theme = next;
      if (terminal) terminal.options.theme = next;
    },
    setFontSize(next) {
      if (fontSize === next) return;
      fontSize = next;
      if (terminal) {
        terminal.options.fontSize = next;
        scheduleFit();
      }
    },
    async dispose() {
      disposed = true;
      // Wait for any in-flight connect to notice `disposed` and close the
      // PTY it created, if any — it's the sole owner of that id. Only close
      // here when a connect already finished and installed a terminalId.
      await lifecycle;
      if (frame) deps.cancelFrame(frame);
      globalThis.document.removeEventListener('visibilitychange', onVisibility);
      pump.dispose();
      try {
        await disconnect();
      } finally {
        const id = state.terminalId;
        terminal?.dispose();
        terminal = null;
        fitAddon = null;
        element.remove();
        if (id) await deps.closeTerminal(tabId, id);
      }
    },
  };
}

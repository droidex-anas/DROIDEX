import { useSyncExternalStore } from 'react';
import { toast } from '../../lib/toast';

/** A document as its store holds it. */
export interface DocCopy {
  title: string;
  text: string;
  /** What the store needs back to tell this copy from a newer one. */
  stamp: string;
  editable: boolean;
}

export interface DocSource {
  read: () => Promise<DocCopy>;
  /** Saves over `base` and returns the stored copy; rejects when a newer one is stored. */
  write: (draft: Pick<DocCopy, 'title' | 'text'>, base: DocCopy) => Promise<DocCopy>;
}

export interface DocState {
  title: string;
  text: string;
  editable: boolean;
  dirty: boolean;
  saving: boolean;
  /** Saved at least once since it was opened. */
  saved: boolean;
  error: string | null;
  /** A copy someone else saved over the one being edited; nothing is saved until one is kept. */
  theirs: DocCopy | null;
}

const SAVE_DELAY_MS = 1500;

export const namedAs = (title: string) => title.trim() || 'Untitled';

/**
 * The one owner of a document's unsaved text. It lives outside React, so
 * leaving the page, the chat or the tab saves what was typed, and a document
 * open in two places is edited as one. A save that fails keeps the text here
 * until the document is opened again.
 */
export class DocSession {
  private state: DocState;
  private readonly listeners = new Set<() => void>();
  private writing: Promise<boolean> | null = null;
  // Bumped by each read and write, so a slower, older read is dropped.
  private epoch = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private readonly source: DocSource,
    private base: DocCopy,
    private readonly onReleased: () => void,
  ) {
    this.state = {
      title: base.title,
      text: base.text,
      editable: base.editable,
      dirty: false,
      saving: false,
      saved: false,
      error: null,
      theirs: null,
    };
  }

  readonly getState = (): DocState => this.state;

  /** The copy last read from or saved to the store. */
  stored(): DocCopy {
    return this.base;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) void this.release();
    };
  };

  edit(change: Partial<Pick<DocState, 'title' | 'text'>>): void {
    if (!this.state.editable) return;
    this.set({ ...change, error: null });
    this.schedule();
  }

  /** Saves what is unsaved now; false when it could not be. */
  async flush(): Promise<boolean> {
    this.cancelTimer();
    while (this.writing) await this.writing;
    if (!this.state.dirty) return true;
    if (this.state.theirs || this.closed) return false;
    this.writing = this.write();
    return this.writing;
  }

  /** Takes in what others saved since. */
  async refresh(): Promise<void> {
    if (this.writing || this.closed) return;
    const epoch = ++this.epoch;
    const copy = await this.source.read();
    if (epoch !== this.epoch) return;
    this.receive(copy, this.base);
    // A conflict that went away by itself leaves text no timer is waiting to save.
    if (!this.timer && !this.state.error) this.schedule();
  }

  keepMine(): void {
    if (!this.state.theirs) return;
    this.base = this.state.theirs;
    this.set({ theirs: null });
    void this.flush();
  }

  takeTheirs(): void {
    const { theirs } = this.state;
    if (!theirs) return;
    this.base = theirs;
    this.set({
      theirs: null,
      title: theirs.title,
      text: theirs.text,
      editable: theirs.editable,
    });
  }

  /** Drops the session with its document, which was deleted. */
  discard(): void {
    this.closed = true;
    this.epoch += 1;
    this.cancelTimer();
    this.onReleased();
  }

  private async write(): Promise<boolean> {
    const epoch = ++this.epoch;
    const { title, text } = this.state;
    const sent = { ...this.base, title: namedAs(title), text };
    this.set({ saving: true, error: null });
    try {
      const stored = await this.source.write(sent, this.base);
      if (this.closed) return false;
      this.receive(stored, sent);
      this.set({ saved: true });
    } catch (cause) {
      // The save may have been refused for a newer copy, or landed and lost its answer.
      const stored = await this.source.read().catch(() => null);
      if (this.closed || epoch !== this.epoch) return false;
      if (stored) this.receive(stored, this.base);
      if (this.state.dirty && !this.state.theirs) {
        this.set({ error: cause instanceof Error ? cause.message : 'Could not save.' });
      }
    } finally {
      this.writing = null;
      this.set({ saving: false });
      if (this.state.dirty && !this.state.error) this.schedule();
    }
    return !this.state.dirty;
  }

  // Merges a stored copy into the draft, which was edited from `base`.
  private receive(copy: DocCopy, base: DocCopy): void {
    const { title, text } = this.state;
    const edited = text !== base.text && text !== copy.text;
    if (edited && copy.text !== base.text) {
      this.set({ theirs: copy });
      return;
    }
    this.base = copy;
    const retitled = namedAs(title) !== namedAs(base.title) || namedAs(title) === copy.title;
    this.set({
      theirs: null,
      editable: copy.editable,
      title: retitled ? title : copy.title,
      text: edited ? text : copy.text,
      error: edited ? this.state.error : null,
    });
  }

  private set(change: Partial<DocState>): void {
    const next = { ...this.state, ...change };
    next.dirty = next.text !== this.base.text || namedAs(next.title) !== namedAs(this.base.title);
    const keys = Object.keys(next) as (keyof DocState)[];
    if (keys.every((key) => next[key] === this.state[key])) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private schedule(): void {
    this.cancelTimer();
    if (this.closed || this.state.theirs || !this.state.dirty) return;
    this.timer = setTimeout(() => void this.flush(), SAVE_DELAY_MS);
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async release(): Promise<void> {
    const saved = await this.flush();
    if (this.listeners.size > 0 || this.closed) return;
    if (saved) this.onReleased();
    else toast.error(`“${namedAs(this.state.title)}” has unsaved changes. Open it to finish.`);
  }
}

const sessions = new Map<string, DocSession>();

declare global {
  interface Window {
    /**
     * Saves every document and answers the titles of those still unsaved after
     * `withinMs`. The desktop host asks before it quits; see `saveDocuments` in
     * electron/main.cjs.
     */
    droidexSaveDocuments?: (withinMs: number) => Promise<string[]>;
  }
}

const saveAll = async () => {
  await Promise.all([...sessions.values()].map((session) => session.flush()));
};
if (typeof window !== 'undefined') {
  window.addEventListener('blur', () => void saveAll());
  window.addEventListener('pagehide', () => void saveAll());
  window.droidexSaveDocuments = async (withinMs) => {
    await Promise.race([saveAll(), new Promise((resolve) => setTimeout(resolve, withinMs))]);
    return [...sessions.values()]
      .map((session) => session.getState())
      .filter(({ dirty }) => dirty)
      .map(({ title }) => namedAs(title));
  };
}

/** The session of the document `key` names, picking up one that still holds unsaved text. */
export function openDocSession(key: string, source: DocSource, copy: DocCopy): DocSession {
  const open = sessions.get(key);
  if (open) {
    void open.refresh().catch(() => undefined);
    return open;
  }
  const session: DocSession = new DocSession(source, copy, () => {
    if (sessions.get(key) === session) sessions.delete(key);
  });
  sessions.set(key, session);
  return session;
}

/** The session `key` has now, if it is open or still holds unsaved text. */
export function docSessionOf(key: string): DocSession | undefined {
  return sessions.get(key);
}

export function useDocState(session: DocSession): DocState {
  return useSyncExternalStore(session.subscribe, session.getState);
}

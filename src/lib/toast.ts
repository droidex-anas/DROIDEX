export type ToastVariant = 'success' | 'error' | 'warning' | 'loading' | 'info';

/** One button beside the message; running it also dismisses the toast. */
export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastItem {
  id: number;
  message: string;
  variant: ToastVariant;
  ttl: number;
  action?: ToastAction;
  /** Runs when the person closes it, not when its time or its state ends. */
  onClose?: () => void;
}

/** What is wrong for as long as it is wrong, as a toast that waits for it to end. */
export interface StandingToast {
  message: string;
  variant: ToastVariant;
  action?: ToastAction;
  onClose?: () => void;
}

type Listener = (toasts: ToastItem[]) => void;

const DEFAULT_TTL_MS = 3200;

let toasts: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

// Live auto-dismiss timers plus each toast's remaining time when paused
// (hovered), so the countdown can resume where it left off.
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const remaining = new Map<number, number>();
const startedAt = new Map<number, number>();

function emit() {
  for (const listener of listeners) listener(toasts);
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener);
  listener(toasts);
  return () => {
    listeners.delete(listener);
  };
}

function scheduleDismiss(id: number, ms: number): void {
  if (typeof setTimeout === 'undefined') return;
  clearTimeout(timers.get(id));
  startedAt.set(id, Date.now());
  remaining.set(id, ms);
  timers.set(
    id,
    setTimeout(() => {
      dismissToast(id);
    }, ms),
  );
}

export function dismissToast(id: number): void {
  clearTimeout(timers.get(id));
  timers.delete(id);
  remaining.delete(id);
  startedAt.delete(id);
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

/** The person closed it: its close button, or Escape. */
export function closeToast(id: number): void {
  const closed = toasts.find((t) => t.id === id);
  dismissToast(id);
  closed?.onClose?.();
}

export function pauseToast(id: number): void {
  if (!timers.has(id)) return;
  clearTimeout(timers.get(id));
  timers.delete(id);
  const left = (remaining.get(id) ?? 0) - (Date.now() - (startedAt.get(id) ?? Date.now()));
  remaining.set(id, Math.max(0, left));
}

export function resumeToast(id: number): void {
  if (timers.has(id) || !remaining.has(id)) return;
  const left = remaining.get(id) ?? 0;
  if (left <= 0) {
    dismissToast(id);
    return;
  }
  scheduleDismiss(id, left);
}

export function pushToast(
  message: string,
  variant: ToastVariant = 'info',
  ttl = DEFAULT_TTL_MS,
  action?: ToastAction,
): number {
  // The same notice raised again while it is still showing stays one toast.
  const shown = toasts.find((t) => t.message === message && t.variant === variant);
  if (shown) return shown.id;
  const id = nextId++;
  toasts = [...toasts, { id, message, variant, ttl, ...(action ? { action } : {}) }];
  emit();
  if (ttl > 0) scheduleDismiss(id, ttl);
  return id;
}

/**
 * Shows, changes or (with null) ends the standing toast held under `id`, and
 * returns the id it is held under now. It changes where it is, so one state
 * following another never pops a card out and back in. Once the person has
 * dismissed it, the next state raises a new one.
 */
export function setStandingToast(id: number | null, next: StandingToast | null): number | null {
  if (!next) {
    if (id !== null) dismissToast(id);
    return null;
  }
  const shown = toasts.some((t) => t.id === id);
  const item = { ...next, id: shown && id !== null ? id : nextId++, ttl: 0 };
  toasts = shown ? toasts.map((t) => (t.id === id ? item : t)) : [...toasts, item];
  emit();
  return item.id;
}

export const toast = {
  success: (message: string) => pushToast(message, 'success'),
  error: (message: string) => pushToast(message, 'error'),
  info: (message: string) => pushToast(message, 'info'),
};

import { useSyncExternalStore } from 'react';
import { isRecord } from '@droidex/protocol';
import { useStoreSelector } from '../hooks/useStore';
import { setStandingToast } from './toast';

const noSubscription = () => () => undefined;

// Each area imports its own English text with its screen. Fetch the other
// catalog as data so a failed module import can't pin a rejection on retry.
export function createUseTranslation<Key extends string>(en: Record<Key, string>, zhCN: string) {
  function translator(messages: Record<string, unknown>) {
    return (key: Key, values?: Record<string, string | number>) => {
      const message = messages[key];
      const text = typeof message === 'string' ? message : en[key];
      return values
        ? text.replace(/{{(\w+)}}/g, (token, name: string) => String(values[name] ?? token))
        : text;
    };
  }

  const english = translator(en);
  const listeners = new Set<() => void>();
  let chinese: typeof english | undefined;
  let loading = false;
  let notice: number | null = null;

  async function loadChinese() {
    if (loading || chinese || !listeners.size) return;
    loading = true;
    try {
      const response = await fetch(zhCN);
      const messages: unknown = response.ok && (await response.json());
      if (!isRecord(messages)) throw new Error('Invalid translation catalog');
      chinese = translator(messages);
    } catch {
      if (listeners.size) {
        notice = setStandingToast(notice, {
          variant: 'error',
          message: 'Could not load Simplified Chinese. Using English.',
          action: { label: 'Retry', run: () => void loadChinese() },
        });
      }
      return;
    } finally {
      loading = false;
    }
    for (const listener of listeners) listener();
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) void loadChinese();
    return () => {
      listeners.delete(listener);
      if (!listeners.size) notice = setStandingToast(notice, null);
    };
  }

  return function useTranslation() {
    const locale = useStoreSelector((state) => state.locale);
    return useSyncExternalStore(
      locale === 'en' ? noSubscription : subscribe,
      () => (locale === 'en' ? english : (chinese ?? english)),
      () => english,
    );
  };
}

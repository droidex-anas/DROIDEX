import { use } from 'react';
import { useStoreSelector } from '../hooks/useStore';
import en from './locales/en.json';
import { toast } from './toast';

type Catalog = typeof en;
export type Translate = (key: keyof Catalog, values?: Record<string, string | number>) => string;

function translator(messages: Catalog): Translate {
  return (key, values) => {
    const text = messages[key] ?? en[key];
    return values
      ? text.replace(/{{(\w+)}}/g, (token, name: string) => String(values[name] ?? token))
      : text;
  };
}

const english = translator(en);
let chinese: Promise<Translate> | undefined;

export function useTranslation(): Translate {
  const locale = useStoreSelector((state) => state.locale);
  if (locale === 'en') return english;
  chinese ??= import('./locales/zh-CN.json')
    .then((messages) => translator(messages.default))
    .catch(() => {
      toast.error('Could not load Simplified Chinese. Using English.');
      return english;
    });
  return use(chinese);
}

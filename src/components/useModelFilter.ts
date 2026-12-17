import { useMemo, useState } from 'react';
import type { ModelInfo, ProviderKind } from '@droidex/protocol';
import { searchModels } from '../lib/modelSearch';
import { categoryOf, categoryOptions, type ModelCategory } from './modelCategories';

/**
 * A model picker's search and category filter over one harness's catalog.
 * Another harness brings another catalog, so the filter starts over with it.
 */
export default function useModelFilter(catalog: ModelInfo[], provider: ProviderKind) {
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<ModelCategory | 'all'>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [filtered, setFiltered] = useState(provider);
  if (filtered !== provider) {
    setFiltered(provider);
    setQuery('');
    setCat('all');
  }

  const catOptions = useMemo(() => categoryOptions(catalog, cat), [catalog, cat]);
  const models = useMemo(() => {
    const visible = cat === 'all' ? catalog : catalog.filter((m) => categoryOf(m) === cat);
    return searchModels(visible, query);
  }, [catalog, query, cat]);

  return { query, setQuery, cat, setCat, catOptions, filterOpen, setFilterOpen, models };
}

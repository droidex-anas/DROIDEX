import { useMemo, useState } from 'react';
import type { SkillInfo } from '@droidex/protocol';
import type { IconComponent } from '@droidex/icons';
import { rankMenuCandidates } from '../../lib/composerMenuRanking';
import { Menu } from '../ui/Menu';
import { Picker, usePicker } from '../ui/Picker';
import { CatalogRowIcon } from './CatalogRowIcon';
import { CATALOG_LIMIT } from './menuItems';

/** One row of the plus menu: what it is, what it does, and how to do it. */
export interface AddRow {
  key: string;
  name: string;
  description: string;
  /** One of the composer's own actions carries a glyph; a row of the harness's
   * catalog carries its own mark, the one the slash menu shows. */
  icon?: IconComponent;
  item?: SkillInfo;
  /** What a search reads besides the name, when not the description alone. */
  search?: string;
  /** A mode or selection the row turns on and off, checked while it is on. */
  checked?: boolean;
  /** Keeps the popover open so a nested picker can take over seamlessly. */
  keepOpen?: boolean;
  run: () => void;
}

export interface AddGroup {
  label: string;
  rows: AddRow[];
}

// What a plus button opens: groups of things to add under one search. A search
// keeps the rows that match, best first, and the group with the best match
// leads, so Enter takes it, as in the slash menu.
export function AddList({
  groups: all,
  placeholder,
  note,
  close,
}: {
  groups: AddGroup[];
  /** What the search reaches. */
  placeholder: string;
  /** Said under the rows, such as why there are none. */
  note?: string;
  close: () => void;
}) {
  const [query, setQuery] = useState('');
  const { groups, count, keys } = useMemo(() => {
    const ranked = all
      .map(({ label, rows }) => {
        const match = rankMenuCandidates(query, rows, (row) => ({
          name: row.name,
          description: row.search ?? row.description,
        }));
        return { label, rows: match.items.slice(0, CATALOG_LIMIT), bestRank: match.bestRank };
      })
      .filter((group) => group.rows.length > 0)
      .sort((a, b) => (query.trim() ? a.bestRank - b.bestRank : 0));
    let start = 0;
    return {
      groups: ranked.map(({ label, rows }) => {
        const group = { label, rows, start };
        start += rows.length;
        return group;
      }),
      count: start,
      keys: ranked.flatMap(({ rows }) => rows.map((row) => row.key)),
    };
  }, [all, query]);
  // A catalog that lands while the menu is open must not move the highlight.
  const picker = usePicker(count, 0, keys);

  return (
    <Picker state={picker}>
      <Picker.Search
        value={query}
        aria-label="Search what to add"
        placeholder={placeholder}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
      />
      <Picker.List label="Add to this prompt" className="max-h-80 overscroll-contain">
        {groups.map((group) => (
          <div key={group.label} role="group" aria-label={group.label}>
            <Menu.Label>{group.label}</Menu.Label>
            {group.rows.map((row, at) => (
              <Picker.Option
                key={row.key}
                index={group.start + at}
                icon={row.icon}
                checked={row.checked}
                onSelect={() => {
                  if (!row.keepOpen) close();
                  row.run();
                }}
              >
                {row.item && <CatalogRowIcon item={row.item} />}
                <Menu.Text description={row.description}>{row.name}</Menu.Text>
              </Picker.Option>
            ))}
          </div>
        ))}
        {note && !query && <Menu.Note>{note}</Menu.Note>}
        {count === 0 && (query || !note) && <Menu.Note>No matches</Menu.Note>}
      </Picker.List>
    </Picker>
  );
}

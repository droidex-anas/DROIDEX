import { useMemo, useState } from 'react';
import type { SkillInfo } from '@droidex/protocol';
import { Books, Paperclip, type IconComponent } from '@droidex/icons';
import { catalogRowText } from '../../lib/catalogRowText';
import { VISUALIZE_COMMAND } from '../../lib/composePrompt';
import { rankMenuCandidates } from '../../lib/composerMenuRanking';
import { VisualizeIcon } from '../icons/VisualizeIcon';
import { Menu } from '../ui/Menu';
import { Picker, usePicker } from '../ui/Picker';
import { CatalogRowIcon } from './CatalogRowIcon';
import { catalogRowKey } from './composerCatalog';
import { CATALOG_LIMIT, harnessOffer, type ProviderAppCommands } from './menuItems';

/** One row of the plus menu: what it is, what it does, and how to do it. */
interface AddRow {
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

function catalogGroups(
  commands: ProviderAppCommands,
  catalog: SkillInfo[],
  onPickRow: (row: SkillInfo) => void,
) {
  const offer = harnessOffer(commands, catalog);
  return [
    { label: 'Commands', rows: catalogRows(offer.commands, onPickRow) },
    { label: 'Skills', rows: catalogRows(offer.skills, onPickRow) },
    { label: 'Plugins', rows: catalogRows(offer.plugins, onPickRow) },
  ];
}

function catalogRows(items: SkillInfo[], onPickRow: (row: SkillInfo) => void): AddRow[] {
  return items.map((item) => ({
    key: catalogRowKey(item),
    ...catalogRowText(item),
    // The name as the harness writes it still finds the row.
    search: `${item.name} ${item.description}`,
    item,
    run: () => {
      onPickRow(item);
    },
  }));
}

// The list under the search, built only while the menu is open. A search keeps
// the rows that match, best first, and the group with the best match leads, so
// Enter takes it, as in the slash menu.
export default function AddPicker({
  visualizeSelected,
  specMode,
  onAttachFiles,
  onOpenLibrary,
  onToggleVisualize,
  commands,
  catalog,
  appTools,
  onPickRow,
  close,
}: {
  visualizeSelected: boolean;
  specMode: boolean;
  onAttachFiles: () => void;
  onOpenLibrary: () => void;
  onToggleVisualize: () => void;
  commands: ProviderAppCommands;
  catalog: SkillInfo[];
  appTools: SkillInfo[];
  onPickRow: (row: SkillInfo) => void;
  close: () => void;
}) {
  const [query, setQuery] = useState('');
  // Reading the catalog into rows is the costly part, so a keystroke in the
  // search only ranks them, and moving the highlight leaves both alone.
  const all = useMemo(() => {
    const spec = commands.commands.find((command) => command.cmd === '/spec');
    const actions: AddRow[] = [
      {
        key: 'files',
        name: 'Files',
        description: 'Attach files or images',
        icon: Paperclip,
        run: onAttachFiles,
      },
      {
        key: 'library',
        name: 'Library files',
        description: 'Attach saved docs, images or files',
        icon: Books,
        search: 'library artifacts docs images files',
        keepOpen: true,
        run: onOpenLibrary,
      },
      {
        key: 'visualize',
        name: 'Visualize',
        description: VISUALIZE_COMMAND.desc,
        icon: VisualizeIcon,
        checked: visualizeSelected,
        run: onToggleVisualize,
      },
      ...catalogRows(appTools, onPickRow),
      ...(spec
        ? [
            {
              key: 'spec',
              name: 'Spec mode',
              description: 'Plan before making changes',
              icon: spec.icon,
              checked: specMode,
              run: spec.run,
            },
          ]
        : []),
    ];
    return [{ label: 'Add', rows: actions }, ...catalogGroups(commands, catalog, onPickRow)];
  }, [
    commands,
    catalog,
    onPickRow,
    visualizeSelected,
    specMode,
    onAttachFiles,
    onOpenLibrary,
    onToggleVisualize,
  ]);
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
        placeholder="Search commands, skills and plugins"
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
        {count === 0 && <Menu.Note>No matches</Menu.Note>}
      </Picker.List>
    </Picker>
  );
}

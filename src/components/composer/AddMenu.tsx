import { type RefObject, useMemo, useRef, useState } from 'react';
import type { Placement } from '@floating-ui/react';
import type { SkillInfo } from '@droidex/protocol';
import { Paperclip, Plus, type IconComponent } from '@droidex/icons';
import { catalogRowText } from '../../lib/catalogRowText';
import { VISUALIZE_COMMAND } from '../../lib/composePrompt';
import { rankMenuCandidates } from '../../lib/composerMenuRanking';
import { VisualizeIcon } from '../icons/VisualizeIcon';
import { Menu } from '../ui/Menu';
import { Picker, usePicker } from '../ui/Picker';
import { Popover } from '../ui/Popover';
import { Tooltip } from '../ui/Tooltip';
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
  run: () => void;
}

// The plus button and what it opens: everything the next prompt can carry
// beyond words, in one searchable list. The composer's own actions lead, then
// the harness's commands, skills and plugins, the same ones `/` and `@` offer.
export default function AddMenu({
  open,
  onOpenChange,
  visualizeSelected,
  specMode,
  onAttachFiles,
  onToggleVisualize,
  commands,
  catalog,
  onPickRow,
  onReturnFocus,
  composerRef,
  placement,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  visualizeSelected: boolean;
  specMode: boolean;
  onAttachFiles: () => void;
  onToggleVisualize: () => void;
  /** DROIDEX's own commands for this harness; `/spec` among them offers spec mode. */
  commands: ProviderAppCommands;
  catalog: SkillInfo[];
  onPickRow: (row: SkillInfo) => void;
  /** Hands focus back to the draft, where the prompt continues. */
  onReturnFocus: () => void;
  /** The composer's card: the menu opens against it, as wide as it is. */
  composerRef: RefObject<HTMLElement | null>;
  placement: Placement;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  // Each opening starts with an empty search, even one that catches the last
  // opening still fading out.
  const [opening, setOpening] = useState(0);
  const [width, setWidth] = useState<number>();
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
      key: 'visualize',
      name: 'Visualize',
      description: VISUALIZE_COMMAND.desc,
      icon: VisualizeIcon,
      checked: visualizeSelected,
      run: onToggleVisualize,
    },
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

  // Closing while focus is in the panel (Escape, a chosen row, a press that
  // has not moved it yet) hands it to the draft rather than the button.
  const close = () => {
    if (panelRef.current?.contains(document.activeElement)) onReturnFocus();
    onOpenChange(false);
  };

  return (
    <>
      <Tooltip label="Add files or a plugin" disabled={open}>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => {
            if (!open) {
              setOpening(opening + 1);
              setWidth(composerRef.current?.offsetWidth);
            }
            onOpenChange(!open);
          }}
          className={`flex size-control-sm shrink-0 items-center justify-center rounded-md transition-colors ${
            open ? 'bg-active text-primary' : 'text-muted hover:bg-active/60 hover:text-primary'
          }`}
          aria-label="Add files or a plugin"
          aria-haspopup="dialog"
          aria-expanded={open}
        >
          <Plus className="size-icon-md" aria-hidden="true" />
        </button>
      </Tooltip>
      <Popover
        ref={panelRef}
        open={open}
        onClose={close}
        anchorRef={triggerRef}
        alignRef={composerRef}
        label="Add to this prompt"
        placement={placement}
        width={width}
      >
        <AddPicker
          key={opening}
          actions={actions}
          commands={commands}
          catalog={catalog}
          onPickRow={onPickRow}
          onChoose={(row) => {
            close();
            row.run();
          }}
        />
      </Popover>
    </>
  );
}

function catalogGroups(
  commands: ProviderAppCommands,
  catalog: SkillInfo[],
  onPickRow: (row: SkillInfo) => void,
) {
  const offer = harnessOffer(commands, catalog);
  const rows = (items: SkillInfo[]): AddRow[] =>
    items.map((item) => ({
      key: catalogRowKey(item),
      ...catalogRowText(item),
      // The name as the harness writes it still finds the row.
      search: `${item.name} ${item.description}`,
      item,
      run: () => {
        onPickRow(item);
      },
    }));
  return [
    { label: 'Commands', rows: rows(offer.commands) },
    { label: 'Skills', rows: rows(offer.skills) },
    { label: 'Plugins', rows: rows(offer.plugins) },
  ];
}

// The list under the search, built only while the menu is open. A search keeps
// the rows that match, best first, and the group with the best match leads, so
// Enter takes it, as in the slash menu.
function AddPicker({
  actions,
  commands,
  catalog,
  onPickRow,
  onChoose,
}: {
  actions: AddRow[];
  commands: ProviderAppCommands;
  catalog: SkillInfo[];
  onPickRow: (row: SkillInfo) => void;
  onChoose: (row: AddRow) => void;
}) {
  const [query, setQuery] = useState('');
  // Reading the catalog into rows is the costly part, so a keystroke in the
  // search only ranks them, and moving the highlight leaves both alone.
  const all = useMemo(
    () => [{ label: 'Add', rows: actions }, ...catalogGroups(commands, catalog, onPickRow)],
    [actions, commands, catalog, onPickRow],
  );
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
                  onChoose(row);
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

import type { SkillInfo } from '@droidex/protocol';
import { Books, Paperclip } from '@droidex/icons';
import { catalogRowText } from '../../lib/catalogRowText';
import { VISUALIZE_COMMAND } from '../../lib/composePrompt';
import { VisualizeIcon } from '../icons/VisualizeIcon';
import { AddList, type AddRow } from './AddList';
import { catalogRowKey } from './composerCatalog';
import { harnessOffer, type ProviderAppCommands } from './menuItems';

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

export function catalogRows(items: SkillInfo[], onPickRow: (row: SkillInfo) => void): AddRow[] {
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

// What the composer's plus menu lists, built only while the menu is open.
export default function AddPicker({
  visualizeSelected,
  specMode,
  onAttachFiles,
  onOpenLibrary,
  onToggleVisualize,
  commands,
  catalog,
  appTools,
  teammates,
  connectors,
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
  teammates: SkillInfo[];
  connectors: SkillInfo[];
  onPickRow: (row: SkillInfo) => void;
  close: () => void;
}) {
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
      description: 'Attach saved docs, images and designs',
      icon: Books,
      search: 'library artifacts docs images files canvas designs',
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
  const groups = [
    { label: 'Add', rows: actions },
    { label: 'Teammates', rows: catalogRows(teammates, onPickRow) },
    { label: 'Connectors', rows: catalogRows(connectors, onPickRow) },
    ...catalogGroups(commands, catalog, onPickRow),
  ];

  return <AddList groups={groups} placeholder="Search what to add" close={close} />;
}

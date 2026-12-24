import { createElement, useCallback, useMemo, useState, type SetStateAction } from 'react';
import type { SkillInfo } from '@droidex/protocol';
import { skillLabel } from '../../lib/composePrompt';
import { CatalogRowIcon } from './CatalogRowIcon';
import { catalogLabel } from './menuItems';
import { VisualizeIcon } from '../icons/VisualizeIcon';
import type { DraftSelection } from './DraftSelections';

export interface DraftSelectionsState {
  activeSkills: SkillInfo[];
  setActiveSkills: (value: SetStateAction<SkillInfo[]>) => void;
  visualizeSelected: boolean;
  setVisualizeSelected: (value: boolean) => void;
  /** The rows painted onto the draft's first line, in the order they read. */
  items: DraftSelection[];
  /** How far the first line must start in, measured by the rendered row. */
  indentPx: number;
  setIndentPx: (px: number) => void;
  clear: () => void;
}

// What the next prompt carries besides its words: the skills it invokes and the
// Visualize plugin. They are selections rather than draft text, so submitting
// re-attaches the command and the words stay the user's own, and they read as one
// row on the draft's first line.
export function useDraftSelections({
  activeSkills,
  setActiveSkills,
  visualizeSelected,
  setVisualizeSelected,
}: Pick<
  DraftSelectionsState,
  'activeSkills' | 'setActiveSkills' | 'visualizeSelected' | 'setVisualizeSelected'
>): DraftSelectionsState {
  const [indentPx, setIndentPx] = useState(0);

  const clear = useCallback(() => {
    setActiveSkills([]);
    setVisualizeSelected(false);
  }, [setActiveSkills, setVisualizeSelected]);

  // Each row's mark is built once per change, so a chip's icon keeps its
  // component identity and never remounts mid-draft.
  const catalogSelections = useMemo(
    () =>
      activeSkills.map((row) => ({
        key: row.filePath,
        ...(row.kind === 'skill'
          ? { label: skillLabel(row.name) }
          : {
              icon: ({ className }: { className?: string }) =>
                createElement(CatalogRowIcon, { item: row, className }),
              label: catalogLabel(row),
            }),
        removeLabel: `Remove the ${catalogLabel(row)} ${row.kind}`,
        onRemove: () => {
          setActiveSkills((prev) => prev.filter((s) => s.filePath !== row.filePath));
        },
      })),
    [activeSkills, setActiveSkills],
  );

  const items: DraftSelection[] = [
    ...(visualizeSelected
      ? [
          {
            key: 'visualize',
            icon: VisualizeIcon,
            label: 'Visualize',
            removeLabel: 'Remove Visualize',
            onRemove: () => {
              setVisualizeSelected(false);
            },
          },
        ]
      : []),
    ...catalogSelections,
  ];

  return {
    activeSkills,
    setActiveSkills,
    visualizeSelected,
    setVisualizeSelected,
    items,
    indentPx,
    setIndentPx,
    clear,
  };
}

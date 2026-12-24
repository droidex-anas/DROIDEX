// A skill picked mid-sentence stays in the draft as its slash name in inline
// code, so the agent reads which part of the prompt it is for. The editor draws
// that code as the skill's chip, one atomic piece that Backspace takes off
// whole, while the text underneath is what is sent. The composer tells the
// editor which skills there are.

import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import { keymap, WidgetType, type EditorView } from '@codemirror/view';
import type { SkillInfo } from '@droidex/protocol';
import { inlineSkillLabel, inlineSkillName, VISUALIZE_SKILL } from '../../lib/composePrompt';
import { catalogLabel } from './menuItems';

type SkillLabels = ReadonlyMap<string, string>;

function labelsFor(skills: readonly SkillInfo[]): SkillLabels {
  return new Map([
    ...skills.map((skill) => [skill.name, catalogLabel(skill)] as const),
    [VISUALIZE_SKILL.name, inlineSkillLabel(VISUALIZE_SKILL.name)] as const,
  ]);
}

/** Tells the editor which skills there are from now on. */
export const setKnownSkills = StateEffect.define<readonly SkillInfo[]>();

const skillLabelsField = StateField.define<SkillLabels>({
  create: () => new Map(),
  update(labels, transaction) {
    for (const effect of transaction.effects)
      if (effect.is(setKnownSkills)) return labelsFor(effect.value);
    return labels;
  },
});

/** The skill the inline code between `from` and `to` names, when it is one. */
export function skillNamedAt(
  state: EditorState,
  from: number,
  to: number,
): { name: string; label: string } | null {
  const labels = state.field(skillLabelsField, false);
  if (!labels?.size) return null;
  const name = inlineSkillName(state.doc.sliceString(from, to));
  const label = name === null ? undefined : labels.get(name);
  return name === null || label === undefined ? null : { name, label };
}

export class SkillChip extends WidgetType {
  constructor(
    readonly name: string,
    readonly label: string,
  ) {
    super();
  }

  eq(other: SkillChip) {
    return other.name === this.name && other.label === this.label;
  }

  toDOM() {
    const chip = document.createElement('span');
    chip.className = 'skill-mention';
    chip.dataset.skill = this.name;
    chip.textContent = this.label;
    return chip;
  }

  // A click on the chip places the caret beside it, as on any text.
  ignoreEvent() {
    return false;
  }
}

// Backspace right after a chip takes the whole skill off in one step, which
// undo puts back; the browser's own deletion would only reach into its text.
// Like a deleted word, it takes one of the spaces around it along.
function deleteSkillBackward(view: EditorView): boolean {
  const { state } = view;
  const caret = state.selection.main;
  if (!caret.empty) return false;
  const start = syntaxTree(state).resolveInner(caret.head, -1);
  for (let node: typeof start | null = start; node; node = node.parent) {
    if (node.name !== 'InlineCode') continue;
    if (node.to !== caret.head || skillNamedAt(state, node.from, node.to) === null) return false;
    const spaced = /^\s?$/.test(state.doc.sliceString(Math.max(0, node.from - 1), node.from));
    const space = spaced && state.doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0;
    view.dispatch({
      changes: { from: node.from, to: node.to + space },
      userEvent: 'delete.backward',
      scrollIntoView: true,
    });
    return true;
  }
  return false;
}

/** The editor's side of inline skills, knowing `skills` from the start. */
export function inlineSkills(skills: readonly SkillInfo[]) {
  return [
    skillLabelsField.init(() => labelsFor(skills)),
    keymap.of([{ key: 'Backspace', run: deleteSkillBackward }]),
  ];
}

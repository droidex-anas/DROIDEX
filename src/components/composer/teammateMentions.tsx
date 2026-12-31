// A teammate named in the draft stays its `@Name`, which is what is sent. The
// editor draws it as the teammate's face and name, one atomic piece.

import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField, type EditorState } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import { createRoot, type Root } from 'react-dom/client';
import type { SkillInfo } from '@droidex/protocol';
import { loadTaggedFace } from '../../features/teammates/lazyFaces';
import { MENTION } from '../../lib/composePrompt';
import { isTypedOut } from './menuItems';

/** Tells the editor which teammates there are from now on. */
export const setKnownTeammates = StateEffect.define<readonly SkillInfo[]>();

export const knownTeammates = StateField.define<readonly SkillInfo[]>({
  create: () => [],
  update(teammates, transaction) {
    for (const effect of transaction.effects) if (effect.is(setKnownTeammates)) return effect.value;
    return teammates;
  },
});

const MENTIONS = new RegExp(MENTION.source, 'gu');
const LITERAL = new Set(['InlineCode', 'FencedCode', 'CodeBlock', 'Table', 'Link', 'URL']);

/** The teammates the draft names. The one still being typed is a word until it can be no other. */
export function mentionsIn(state: EditorState): { name: string; from: number; to: number }[] {
  const teammates = state.field(knownTeammates, false) ?? [];
  if (teammates.length === 0) return [];
  const caret = state.selection.main.head;
  return [...state.doc.toString().matchAll(MENTIONS)].flatMap(({ 0: tag, 1: typed, index }) => {
    const name = teammates.find((one) => one.name.toLowerCase() === typed.toLowerCase())?.name;
    const to = index + tag.length;
    if (name === undefined || (caret === to && !isTypedOut(typed, teammates))) return [];
    return isLiteral(state, index) ? [] : [{ name, from: index, to }];
  });
}

function isLiteral(state: EditorState, at: number): boolean {
  const inner = syntaxTree(state).resolveInner(at, 1);
  for (let node: typeof inner | null = inner; node; node = node.parent)
    if (LITERAL.has(node.name)) return true;
  return false;
}

const faces = new WeakMap<HTMLElement, Root>();

export class TeammateChip extends WidgetType {
  constructor(readonly name: string) {
    super();
  }

  eq(other: TeammateChip) {
    return other.name === this.name;
  }

  toDOM() {
    const chip = document.createElement('span');
    chip.className = 'skill-mention teammate-mention';
    // Its place has a size of its own, so the words stay put while the face is drawn.
    const face = document.createElement('span');
    chip.append(face, this.name);
    const root = createRoot(face);
    faces.set(chip, root);
    // Not `lazy`: React would hold back its fallback's end, and the face, for a moment.
    loadTaggedFace().then(
      (face) => {
        if (faces.has(chip)) root.render(<face.default name={this.name} size={20} />);
      },
      () => undefined, // The name stands without it.
    );
    return chip;
  }

  destroy(chip: HTMLElement) {
    const root = faces.get(chip);
    faces.delete(chip);
    // The editor can drop a chip while React is drawing, which then can't unmount.
    queueMicrotask(() => root?.unmount());
  }

  // A click on the chip places the caret beside it, as on any text.
  ignoreEvent() {
    return false;
  }
}

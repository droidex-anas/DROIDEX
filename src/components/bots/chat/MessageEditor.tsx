import type { ComponentProps, Ref } from 'react';
import type { SkillInfo } from '@droidex/protocol';
import { EditorView } from '@codemirror/view';
import ComposerEditor, { type ComposerHandle } from '../../composer/ComposerEditor';
import { markdownStyles } from '../../composer/liveMarkdownTheme';

// The app's own composer in the bot's field: a link you paste looks like one at
// once. It loads apart, as the editor is large.

const THEME = [
  EditorView.theme({
    '&': { fontSize: 'var(--font-size-prose)', maxHeight: '8rem' },
    '.cm-scroller': { lineHeight: 'var(--line-height-prose)', overflow: 'auto' },
    '.cm-content': { padding: '0.25rem 0.5rem' },
    '.cm-line': { padding: '0' },
  }),
  markdownStyles,
];
const NO_SKILLS: SkillInfo[] = [];
const ignore = () => undefined;

export default function MessageEditor({
  ref,
  ...props
}: Pick<
  ComponentProps<typeof ComposerEditor>,
  | 'value'
  | 'placeholder'
  | 'prediction'
  | 'ariaLabel'
  | 'onChange'
  | 'onKeyDown'
  | 'onPasteFiles'
  | 'onPasteLongText'
  | 'onReady'
> & { ref: Ref<ComposerHandle> }) {
  return (
    <ComposerEditor
      ref={ref}
      {...props}
      theme={THEME}
      leadPx={0}
      trailPx={0}
      indentPx={0}
      skills={NO_SKILLS}
      onCaret={ignore}
      onPasted={ignore}
      onContextMenu={ignore}
    />
  );
}

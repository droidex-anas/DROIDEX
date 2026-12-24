import type { Extension } from '@codemirror/state';
import { EditorView, placeholder } from '@codemirror/view';

/** The predicted prompt in place of the placeholder, in the same quiet grey. */
export function ghostText(prediction: string): Extension {
  return [
    placeholder(() => {
      const ghost = document.createElement('span');
      ghost.className = 'animate-fade-in';
      ghost.textContent = prediction;
      return ghost;
    }),
    // The editor hides a drawn placeholder from screen readers.
    EditorView.contentAttributes.of({
      'aria-placeholder': `Suggested prompt: ${prediction} Press Tab to use it.`,
    }),
  ];
}

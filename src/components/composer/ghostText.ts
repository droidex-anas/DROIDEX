import type { Extension } from '@codemirror/state';
import { EditorView, placeholder } from '@codemirror/view';
import { KBD_CLASS } from '../ui/Kbd';

/** The predicted prompt in place of the placeholder, with the key that takes it. */
export function ghostText(prediction: string): Extension {
  return [
    placeholder(() => {
      const ghost = document.createElement('span');
      // Unlike a hint, a prompt is there to be read whole.
      ghost.className = 'animate-fade-in whitespace-pre-wrap';
      const key = document.createElement('kbd');
      key.className = `${KBD_CLASS} ml-2`;
      key.textContent = 'Tab';
      ghost.append(prediction, key);
      return ghost;
    }),
    // The editor hides a drawn placeholder from screen readers.
    EditorView.contentAttributes.of({
      'aria-placeholder': `Suggested prompt: ${prediction} Press Tab to use it.`,
    }),
  ];
}

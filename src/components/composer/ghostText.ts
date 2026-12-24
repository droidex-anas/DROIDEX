import type { Extension } from '@codemirror/state';
import { EditorView, placeholder } from '@codemirror/view';
import { getLocalStorage } from '../../lib/localStorage';
import { KBD_CLASS } from '../ui/Kbd';

const TAB_USED_KEY = 'droid-prediction-tab-used';

/** Whoever used Tab once knows it, so from then on the prediction stands alone. */
export function noteTabUsed(): void {
  getLocalStorage()?.setItem(TAB_USED_KEY, 'true');
}

/** The predicted prompt in place of the placeholder, and until its first use the key that takes it. */
export function ghostText(prediction: string): Extension {
  return [
    placeholder(() => {
      const ghost = document.createElement('span');
      ghost.className = 'animate-fade-in';
      ghost.append(prediction);
      if (!getLocalStorage()?.getItem(TAB_USED_KEY)) {
        const key = document.createElement('kbd');
        key.className = `${KBD_CLASS} ml-2`;
        key.textContent = 'Tab';
        ghost.append(key);
      }
      return ghost;
    }),
    // The editor hides a drawn placeholder from screen readers.
    EditorView.contentAttributes.of({
      'aria-placeholder': `Suggested prompt: ${prediction} Press Tab to use it.`,
    }),
  ];
}

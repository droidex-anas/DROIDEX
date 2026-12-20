import { prefersReducedMotion } from '../../../lib/motion';

/** Scrolls the chat to a message and nudges its bubble, so you can tell which one. */
export function revealItem(itemId: string): void {
  const row = document.querySelector(`[data-item-id="${CSS.escape(itemId)}"]`);
  const bubble = row?.firstElementChild;
  if (!(bubble instanceof HTMLElement)) return;
  const still = prefersReducedMotion();
  row?.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  if (still) return;
  bubble.classList.remove('bot-item-flash');
  void bubble.offsetWidth;
  bubble.classList.add('bot-item-flash');
  bubble.addEventListener(
    'animationend',
    () => {
      bubble.classList.remove('bot-item-flash');
    },
    { once: true },
  );
}

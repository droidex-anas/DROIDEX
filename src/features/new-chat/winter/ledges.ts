import { CELL, createDrift, type Drift } from './drift';
import { addPiece, type Pieces } from './pieces';

const LEDGE = '[data-snow-ledge]';
// Words with no card behind them: they hold no snow, but the scene keeps under them.
const CLEAR = '[data-snow-clear]';
// Keeps the snow off the rounded corners.
const CORNER = 11;

// A card scrolled from its place would carry its snow over what is above it.
function isScrolled(element: Element, page: Element): boolean {
  for (let at = element.parentElement; at && at !== page; at = at.parentElement) {
    if (at.scrollTop > 0) return true;
  }
  return false;
}

/** The top edges of the page's cards, bare until a snowball lands on one. */
export class Ledges {
  private readonly drifts = new Map<Element, Drift>();
  // Observing an element again would report it again, without end.
  private readonly words = new WeakSet<Element>();
  private readonly observer: ResizeObserver;
  /** The bottom of the lowest card or words when last measured. */
  end = 0;

  constructor(
    private readonly page: Element,
    onMoved: () => void,
  ) {
    this.observer = new ResizeObserver(onMoved);
  }

  stop(): void {
    this.observer.disconnect();
  }

  /** Finds the cards again and moves their snow to where they are now. */
  measure(): Drift[] {
    const page = this.page.getBoundingClientRect();
    const found = new Set(this.page.querySelectorAll(LEDGE));
    for (const element of this.drifts.keys()) {
      if (!found.has(element)) this.drifts.delete(element);
    }
    const shown: Drift[] = [];
    this.end = 0;
    for (const element of this.page.querySelectorAll(CLEAR)) {
      this.end = Math.max(this.end, Math.round(element.getBoundingClientRect().bottom - page.top));
      if (this.words.has(element)) continue;
      this.words.add(element);
      this.observer.observe(element);
    }
    for (const element of found) {
      const box = element.getBoundingClientRect();
      this.end = Math.max(this.end, Math.round(box.bottom - page.top));
      const columns = Math.max(1, Math.floor((box.width - CORNER * 2) / CELL));
      let drift = this.drifts.get(element);
      if (drift?.rest.length !== columns) {
        drift = createDrift(0, 0, new Float32Array(columns));
        this.drifts.set(element, drift);
        // Its parent changes size whenever the card moves, grows or goes.
        if (element.parentElement) this.observer.observe(element.parentElement);
      }
      drift.left = Math.round(box.left - page.left + CORNER);
      drift.base = Math.round(box.top - page.top);
      if (!isScrolled(element, this.page)) shown.push(drift);
    }
    return shown;
  }

  /** The snow on the card an event came from. */
  under(target: EventTarget | null): Drift | undefined {
    const element = target instanceof Element ? target.closest(LEDGE) : null;
    return element ? this.drifts.get(element) : undefined;
  }
}

/** Knocks the snow off a card: it hops, slides outward and falls behind. */
export function clearLedge(ledge: Drift, pieces: Pieces): void {
  if (ledge.level) return;
  const { height, target } = ledge;
  const middle = height.length / 2;
  for (let column = 0; column < height.length; column++) {
    if (height[column] > CELL / 2 && Math.random() < 0.55) {
      const outward = (column - middle) / middle;
      addPiece(
        pieces,
        'snow',
        ledge.left + column * CELL,
        ledge.base - height[column],
        outward * 110 + (Math.random() - 0.5) * 50,
        -40 - Math.random() * 90,
        0.5 + Math.random() * 0.4,
      );
    }
    height[column] = 0;
    target[column] = 0;
  }
  ledge.level = true;
}

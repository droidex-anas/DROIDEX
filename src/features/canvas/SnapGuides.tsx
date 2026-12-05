// The lines a snapped drag lined up on and the spaces it measured, or the
// distances Alt measures under the pointer, drawn in screen space above the
// board's world layer so they stay hairlines at any zoom. They are drawn
// outside React: a held frame's marks change with every move of the hand, Alt's
// in Edit with every element the pointer crosses, and both kinds follow the
// live view.

import { useLayoutEffect, useState } from 'react';
import type { BoardStage } from './boardStage';
import type { Viewport } from './canvasGeometry';
import type { HeldFrames } from './heldFrames';
import { distanceLabel } from './measureDistances';
import { layOutGuides, type Box, type GuideMarks, type Size } from './snapGuideLayout';
import type { AltMarks } from './useHoverMeasurements';

/** What the held frames snapped on while a hand holds any, else what Alt measured. */
export function StageSnapGuides({
  held,
  measured,
  stage,
}: {
  held: HeldFrames;
  measured: AltMarks;
  stage: BoardStage;
}) {
  const [layer] = useState(() => new SnapGuideLayer());
  useLayoutEffect(() => {
    let altMarks = measured.read();
    const draw = () => {
      layer.draw(held.readMarks() ?? altMarks, stage.viewport);
    };
    draw();
    // A distance is measured once a hold, so a font or zoom changed since is read anew.
    const stopHold = held.subscribe(layer.forgetSizes);
    const stopHeld = held.onMarks(draw);
    const stopStage = stage.subscribe(draw);
    const stopAlt = measured.subscribe(() => {
      altMarks = measured.read();
      draw();
    });
    const onFontsLoaded = () => {
      layer.forgetSizes();
      draw();
    };
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    fonts?.addEventListener('loadingdone', onFontsLoaded);
    return () => {
      stopHold();
      stopHeld();
      stopStage();
      stopAlt();
      fonts?.removeEventListener('loadingdone', onFontsLoaded);
    };
  }, [held, layer, measured, stage]);
  return <div aria-hidden className="canvas-snap" ref={layer.attach} />;
}

interface GapNodes {
  line: HTMLElement;
  pill: HTMLElement;
  /** The distance the pill shows, and its size on screen, read once per digit shape. */
  label: string | null;
  size: Size | null;
}

/**
 * `.canvas-snap-pill` renders tabular numerals and `distanceLabel` emits only
 * digits plus an optional `.5`, so pills with the same length and decimal flag
 * share exact dimensions without forcing another layout read.
 */
function pillSizeKey(label: string): string {
  return label.includes('.') ? `${String(label.length)}.` : String(label.length);
}

/** Font and zoom tokens that affect pill text width without changing zoom scale. */
function pillFontSignature(): string {
  if (typeof document === 'undefined') return '';
  const { style } = document.documentElement;
  return `${style.getPropertyValue('--ui-font-family')}\0${style.getPropertyValue('--ui-font-size')}\0${style.getPropertyValue('--ui-zoom')}`;
}

/** The guides' elements, kept while the marks keep their count so each distance is measured once. */
class SnapGuideLayer {
  private node: HTMLElement | null = null;
  private lines: HTMLElement[] = [];
  private gaps: GapNodes[] = [];
  private fontSignature = '';
  private readonly pillSizes = new Map<string, Size>();

  attach = (node: HTMLElement | null): void => {
    this.node = node;
    this.lines = [];
    this.gaps = [];
    this.fontSignature = '';
    this.pillSizes.clear();
  };

  forgetSizes = (): void => {
    this.pillSizes.clear();
    for (const nodes of this.gaps) nodes.size = null;
  };

  draw(marks: GuideMarks, viewport: Viewport): void {
    const { node } = this;
    if (!node) return;
    const signature = pillFontSignature();
    if (signature !== this.fontSignature) {
      this.fontSignature = signature;
      this.forgetSizes();
    }
    if (this.lines.length !== marks.guides.length || this.gaps.length !== marks.gaps.length)
      this.recount(node, marks);
    if (marks.gaps.length === 0 && marks.guides.length === 0) return;
    marks.gaps.forEach((gap, index) => {
      const nodes = this.gaps[index];
      const label = distanceLabel(gap.to - gap.from);
      nodes.line.dataset.axis = gap.axis;
      nodes.pill.dataset.axis = gap.axis;
      if (nodes.label === label) return;
      nodes.pill.textContent = label;
      nodes.label = label;
      nodes.size = this.pillSizes.get(pillSizeKey(label)) ?? null;
    });
    // Read after every write, so a draw lays the page out at most once, and only for a new digit shape.
    for (const nodes of this.gaps) {
      if (nodes.size !== null) continue;
      const measured = { width: nodes.pill.offsetWidth, height: nodes.pill.offsetHeight };
      nodes.size = measured;
      if (nodes.label !== null) this.pillSizes.set(pillSizeKey(nodes.label), measured);
    }
    const laidOut = layOutGuides(
      marks,
      viewport,
      this.gaps.map(({ size }) => size ?? { width: 0, height: 0 }),
    );
    laidOut.lines.forEach((box, index) => {
      place(this.lines[index], box);
    });
    laidOut.gaps.forEach(({ line, pill, beside }, index) => {
      const nodes = this.gaps[index];
      place(nodes.line, line);
      // By translate, so the pill's own centring transform still applies, and at
      // whole pixels as left and top laid it out, since a fractional one blurs its edges.
      nodes.pill.style.translate = `${String(Math.round(pill.left))}px ${String(Math.round(pill.top))}px`;
      nodes.pill.toggleAttribute('data-beside', beside);
    });
  }

  /** Keeps the elements already drawn, lines before spaces, each space's pill after its line. */
  private recount(node: HTMLElement, marks: GuideMarks): void {
    this.lines = marks.guides.map((_, index) => this.lines.at(index) ?? span('canvas-snap-line'));
    this.gaps = marks.gaps.map(
      (_, index) =>
        this.gaps.at(index) ?? {
          line: span('canvas-snap-gap'),
          pill: span('canvas-snap-pill'),
          label: null,
          size: null,
        },
    );
    node.replaceChildren(...this.lines, ...this.gaps.flatMap(({ line, pill }) => [line, pill]));
  }
}

function span(className: string): HTMLElement {
  const element = document.createElement('span');
  element.className = className;
  return element;
}

function place(element: HTMLElement, box: Box): void {
  element.style.translate = `${String(box.left)}px ${String(box.top)}px`;
  element.style.width = `${String(box.width)}px`;
  element.style.height = `${String(box.height)}px`;
}

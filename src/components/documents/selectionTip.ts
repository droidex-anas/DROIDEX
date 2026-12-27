import { getOverflowAncestors } from '@floating-ui/react';
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, showTooltip, tooltips, ViewPlugin, type Tooltip } from '@codemirror/view';

const setShown = StateEffect.define<boolean>();

// A shorter move is a click that slipped.
const DRAG_THRESHOLD_PX = 4;

/** The selected words, narrowed to the middle where a bar `width` wide is centred over them. */
function middleOfSelection(view: EditorView, width: number) {
  const { from, to } = view.state.selection.main;
  const page = view.contentDOM.getBoundingClientRect();
  // Null for an end that is scrolled too far away to be drawn.
  const start = view.coordsAtPos(from, 1);
  const end = view.coordsAtPos(to, -1);
  const oneLine = start && end && end.top < start.bottom;
  const middle = oneLine ? (start.left + end.right) / 2 : (page.left + page.right) / 2;
  const left = middle - width / 2;
  return {
    left,
    right: left + width,
    top: start?.top ?? page.top,
    bottom: end?.bottom ?? page.bottom,
  };
}

/**
 * Holds a place centred above words dragged across for the formatting bar,
 * handed to `onHost` to draw into. A double click, a key or a copy selects
 * without asking for it; the shortcuts and the page's own bar format those.
 */
export function selectionTip(onHost: (host: HTMLElement | null) => void): Extension {
  const create: Tooltip['create'] = (view) => {
    const dom = document.createElement('div');
    return {
      dom,
      offset: { x: 0, y: 6 },
      getCoords: () => middleOfSelection(view, dom.offsetWidth),
      // It is placed once before the bar is drawn into it, when its width is not known.
      positioned: () => {
        dom.style.visibility = dom.offsetWidth > 0 ? 'visible' : 'hidden';
      },
      mount: () => {
        onHost(dom);
      },
      destroy: () => {
        onHost(null);
      },
    };
  };
  const field = StateField.define<Tooltip | null>({
    create: () => null,
    update(tip, tr) {
      const { from, empty } = tr.state.selection.main;
      if (empty || tr.state.readOnly) return null;
      const asked = tr.effects.find((effect) => effect.is(setShown));
      const stays = tip !== null && (!tr.selection || tr.isUserEvent('input.format'));
      if (!(asked ? asked.value : stays)) return null;
      return tip?.pos === from ? tip : { pos: from, above: true, create };
    },
    provide: (tip) => showTooltip.from(tip),
  });
  const drag = ViewPlugin.define((view) => {
    let pressedAt: { x: number; y: number } | null = null;
    const onPress = ({ button, clientX, clientY }: MouseEvent) => {
      pressedAt = button === 0 ? { x: clientX, y: clientY } : null;
    };
    const onRelease = ({ clientX, clientY, shiftKey }: MouseEvent) => {
      if (!pressedAt) return;
      const moved = Math.hypot(clientX - pressedAt.x, clientY - pressedAt.y);
      pressedAt = null;
      if (moved < DRAG_THRESHOLD_PX && !shiftKey) return;
      // After the editor has read the selection this press ended on.
      requestAnimationFrame(() => {
        const { from, to } = view.state.selection.main;
        if (view.dom.isConnected && view.hasFocus && view.state.sliceDoc(from, to).trim())
          view.dispatch({ effects: setShown.of(true) });
      });
    };
    const { contentDOM } = view;
    const { ownerDocument } = contentDOM;
    contentDOM.addEventListener('mousedown', onPress);
    ownerDocument.addEventListener('mouseup', onRelease);
    return {
      destroy() {
        contentDOM.removeEventListener('mousedown', onPress);
        ownerDocument.removeEventListener('mouseup', onRelease);
      },
    };
  });
  return [
    field,
    drag,
    EditorView.domEventObservers({
      copy: (_event, view) => {
        if (view.state.field(field)) view.dispatch({ effects: setShown.of(false) });
      },
    }),
    // The part of the page in view, so the bar never covers what is above it.
    tooltips({
      tooltipSpace: (view) => {
        const scroller = getOverflowAncestors(view.dom)[0];
        return scroller instanceof Element
          ? scroller.getBoundingClientRect()
          : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
      },
    }),
    EditorView.theme({ '.cm-tooltip': { border: 'none', backgroundColor: 'transparent' } }),
  ];
}

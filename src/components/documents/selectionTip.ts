import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, showTooltip, ViewPlugin, type Tooltip } from '@codemirror/view';

const settled = StateEffect.define();

/**
 * Holds a place above selected text for the formatting bar, handed to `onHost`
 * to draw into. It appears once the selection is made, not while it is dragged.
 */
export function selectionTip(onHost: (host: HTMLElement | null) => void): Extension {
  const create = (): ReturnType<Tooltip['create']> => {
    const dom = document.createElement('div');
    return {
      dom,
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
      const shows =
        tr.effects.some((effect) => effect.is(settled)) ||
        (tip !== null && (!tr.selection || tr.isUserEvent('input.format')));
      if (!shows) return null;
      return tip?.pos === from ? tip : { pos: from, above: true, create };
    },
    provide: (tip) => showTooltip.from(tip),
  });
  const settle = ViewPlugin.define((view) => {
    const onRelease = () => {
      // After the editor has read the selection this press or key ended on.
      requestAnimationFrame(() => {
        if (view.dom.isConnected && view.hasFocus && !view.state.selection.main.empty)
          view.dispatch({ effects: settled.of(null) });
      });
    };
    const { ownerDocument } = view.dom;
    ownerDocument.addEventListener('mouseup', onRelease);
    ownerDocument.addEventListener('keyup', onRelease);
    return {
      destroy() {
        ownerDocument.removeEventListener('mouseup', onRelease);
        ownerDocument.removeEventListener('keyup', onRelease);
      },
    };
  });
  return [
    field,
    settle,
    EditorView.theme({ '.cm-tooltip': { border: 'none', backgroundColor: 'transparent' } }),
  ];
}

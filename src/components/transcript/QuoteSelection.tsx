import { useEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { getOverflowAncestors } from '@floating-ui/react';
import { Copy, Quote } from '@droidex/icons';
import { withQuote, type EditChatDraft } from '../../features/composer-drafts/chatDraft';
import { useStoreSelector } from '../../hooks/useStore';
import { formatChord, matchesChord } from '../../lib/shortcuts';
import { toast } from '../../lib/toast';
import QuoteReply from '../composer/QuoteReply';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { Menu } from '../ui/Menu';
import { usePopoverPosition, type AnchorPoint } from '../ui/usePopoverPosition';

// Three clicks on the last line select it up to the start of whatever comes after the transcript.
function holds(transcript: HTMLElement, range: Range): boolean {
  if (!transcript.contains(range.startContainer)) return false;
  if (transcript.contains(range.endContainer)) return true;
  const inside = range.cloneRange();
  inside.setEnd(transcript, transcript.childNodes.length);
  return inside.toString().trim() === range.toString().trim();
}

/** The text selected in the transcript as it reads, or nothing when the selection reaches outside. */
function selectedTextIn(transcript: HTMLElement): string {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !holds(transcript, selection.getRangeAt(0))) return '';
  return selection
    .toString()
    .replace(/^\s*\n/, '')
    .trimEnd();
}

// Selected code reads as code in the quote, not as the Markdown its signs would make.
function quoteOf(text: string): string {
  const range = window.getSelection()?.getRangeAt(0).commonAncestorContainer;
  const code = (range instanceof Element ? range : range?.parentElement)?.closest('pre, code');
  if (!code) return text;
  const longestTicks = Math.max(0, ...(text.match(/`+/g) ?? []).map((ticks) => ticks.length));
  const block = code.closest('pre');
  if (!block) {
    const ticks = '`'.repeat(longestTicks + 1);
    return longestTicks > 0 ? `${ticks} ${text} ${ticks}` : `${ticks}${text}${ticks}`;
  }
  const fence = '`'.repeat(Math.max(3, longestTicks + 1));
  const language = block.querySelector('code')?.dataset.language ?? '';
  return `${fence}${language}\n${text}\n${fence}`;
}

// A link and a picture have menus of their own, unless the selection reaches past the link.
function hasOwnMenu(target: Element): boolean {
  if (target.closest('img, input, textarea')) return true;
  const link = target.closest('a');
  const selection = window.getSelection();
  if (!link || !selection) return false;
  return link.contains(selection.anchorNode) && link.contains(selection.focusNode);
}

// With its formatting, as ⌘C copies it: a table stays a table in a document.
function copySelection(text: string) {
  const selected = document.createElement('div');
  const selection = window.getSelection();
  if (selection?.rangeCount) selected.append(selection.getRangeAt(0).cloneContents());
  for (const control of selected.querySelectorAll('button, svg')) control.remove();
  const blob = (content: string, type: string) => new Blob([content], { type });
  navigator.clipboard
    .write([
      new ClipboardItem({
        'text/plain': blob(text, 'text/plain'),
        'text/html': blob(selected.innerHTML, 'text/html'),
      }),
    ])
    .catch(() => toast.error('Could not copy that text.'));
}

/** Part of the transcript that is being quoted, and where what opens for it goes. */
interface Selected {
  text: string;
  quote: string;
  range: Range;
  at: AnchorPoint;
  side: 'top' | 'bottom';
}

// A shorter move is a click that slipped.
const DRAG_THRESHOLD_PX = 4;
// The button, and the gap under it.
const OFFER_ROOM_PX = 48;

// Over the middle of the words, or under it when the view has no room above their first line.
function selectedIn(transcript: HTMLElement): Selected | null {
  const text = selectedTextIn(transcript);
  const range = text ? window.getSelection()?.getRangeAt(0).cloneRange() : undefined;
  if (!range) return null;
  const box = range.getBoundingClientRect();
  const view = getOverflowAncestors(transcript)[0];
  const viewTop = view instanceof Element ? view.getBoundingClientRect().top : 0;
  const side = box.top - viewTop < OFFER_ROOM_PX ? 'bottom' : 'top';
  return {
    text,
    quote: quoteOf(text),
    range,
    at: { x: box.left + box.width / 2, y: box[side] },
    side,
  };
}

/** The button centred over words just selected. It never takes the focus, which would let go of them. */
function QuoteOffer({
  selected,
  transcriptRef,
  onQuote,
}: {
  selected: Selected;
  transcriptRef: RefObject<HTMLElement | null>;
  onQuote: () => void;
}) {
  const { setFloating, floatingStyles, side, isPositioned, anchorHidden } = usePopoverPosition({
    open: true,
    anchorRef: transcriptRef,
    anchorPoint: selected.at,
    placement: selected.side,
    offsetPx: 6,
  });
  return createPortal(
    <div ref={setFloating} style={floatingStyles} className="z-popover" inert={anchorHidden}>
      <div
        data-side={side}
        className={cn(
          'floating-layer rounded-lg bg-raised p-1 shadow-lg',
          isPositioned && !anchorHidden ? 'floating-layer-enter' : 'opacity-0',
        )}
      >
        <Button
          variant="ghost"
          size="sm"
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={onQuote}
        >
          Quote
        </Button>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Quotes the text selected in a transcript into its chat's draft: from the button
 * that comes up over words dragged across, by right-click or by shortcut. Each
 * opens a box to answer it in.
 */
export default function QuoteSelection({
  transcriptRef,
  editDraft,
}: {
  transcriptRef: RefObject<HTMLElement | null>;
  editDraft: EditChatDraft;
}) {
  const chord = useStoreSelector((state) => state.shortcutBindings.quoteSelection);
  const [offered, setOffered] = useState<Selected | null>(null);
  const [menu, setMenu] = useState<Selected | null>(null);
  const [replying, setReplying] = useState<Selected | null>(null);

  useEffect(() => {
    const transcript = transcriptRef.current;
    if (!transcript) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesChord(event, chord)) return;
      const selected = selectedIn(transcript);
      if (!selected) return;
      event.preventDefault();
      setOffered(null);
      setReplying(selected);
    };
    // What was selected when the pointer went down, until the selection changes:
    // a press on a button leaves it be, and brings up no offer.
    let held: string | null = null;
    let pressedAt = { x: 0, y: 0 };
    const onPointerDown = ({ clientX, clientY }: PointerEvent) => {
      held = selectedTextIn(transcript);
      pressedAt = { x: clientX, y: clientY };
    };
    // A press that lets go of the selection does so only after the button comes up.
    const onPointerUp = ({ button, target, clientX, clientY, shiftKey }: PointerEvent) => {
      if (button !== 0 || (target instanceof Element && target.closest('.floating-layer'))) return;
      // A double click also selects, often a word nobody meant to quote.
      const moved = Math.hypot(clientX - pressedAt.x, clientY - pressedAt.y);
      if (moved < DRAG_THRESHOLD_PX && !shiftKey) return;
      requestAnimationFrame(() => {
        const selected = selectedIn(transcript);
        if (selected?.text !== held) setOffered(selected);
      });
    };
    const onSelectionChange = () => {
      held = null;
      setOffered((offer) => {
        if (!offer) return null;
        return selectedTextIn(transcript) === offer.text ? offer : null;
      });
    };
    const onContextMenu = (event: MouseEvent) => {
      const selected = selectedIn(transcript);
      if (!selected || !(event.target instanceof Element) || hasOwnMenu(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      setOffered(null);
      setMenu({ ...selected, at: { x: event.clientX, y: event.clientY }, side: 'bottom' });
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerUp, true);
    document.addEventListener('selectionchange', onSelectionChange);
    // Captured, so a selection that runs across a link opens this menu and not the link's.
    transcript.addEventListener('contextmenu', onContextMenu, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      document.removeEventListener('selectionchange', onSelectionChange);
      transcript.removeEventListener('contextmenu', onContextMenu, true);
    };
  }, [chord, transcriptRef]);

  // Writing the reply takes the selection away, so the words it answers stay lit.
  useEffect(() => {
    if (!replying) return;
    CSS.highlights.set('quoted', new Highlight(replying.range));
    return () => {
      CSS.highlights.delete('quoted');
    };
  }, [replying]);

  return (
    <>
      {offered && (
        <QuoteOffer
          selected={offered}
          transcriptRef={transcriptRef}
          onQuote={() => {
            setOffered(null);
            setReplying(offered);
          }}
        />
      )}
      <Menu
        open={menu !== null}
        onClose={() => {
          setMenu(null);
        }}
        anchorRef={transcriptRef}
        anchorPoint={menu?.at}
        label="Selected text"
        width={200}
        onContextMenu={(event) => {
          event.preventDefault();
        }}
      >
        <Menu.Item
          icon={Quote}
          onSelect={() => {
            setReplying(menu);
          }}
        >
          Quote
          <Menu.Shortcut>{formatChord(chord)}</Menu.Shortcut>
        </Menu.Item>
        <Menu.Item
          icon={Copy}
          onSelect={() => {
            if (menu) copySelection(menu.text);
          }}
        >
          Copy
          <Menu.Shortcut>{formatChord('Meta+C')}</Menu.Shortcut>
        </Menu.Item>
      </Menu>
      <QuoteReply
        open={replying !== null}
        onClose={() => {
          setReplying(null);
        }}
        anchorRef={transcriptRef}
        anchorPoint={replying?.at}
        placement={replying?.side}
        quote={replying?.quote ?? ''}
        onDone={(reply) => {
          if (replying) editDraft(transcriptRef.current, withQuote(replying.quote, reply));
          setReplying(null);
        }}
      />
    </>
  );
}

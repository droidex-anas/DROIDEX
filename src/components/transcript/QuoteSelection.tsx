import { useEffect, useRef, useState, type RefObject } from 'react';
import { Copy, Quote } from '@droidex/icons';
import { withQuote, type EditChatDraft } from '../../features/composer-drafts/chatDraft';
import { useStoreSelector } from '../../hooks/useStore';
import { formatChord, matchesChord } from '../../lib/shortcuts';
import { toast } from '../../lib/toast';
import { Menu } from '../ui/Menu';
import type { AnchorPoint } from '../ui/usePopoverPosition';

/** The text selected in the transcript as it reads, or nothing when the selection reaches outside. */
function selectedTextIn(transcript: HTMLElement): string {
  const selection = window.getSelection();
  if (
    !selection ||
    !transcript.contains(selection.anchorNode) ||
    !transcript.contains(selection.focusNode)
  ) {
    return '';
  }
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

/** Quotes the text selected in a transcript into its chat's draft, by right-click or shortcut. */
export default function QuoteSelection({
  transcriptRef,
  editDraft,
}: {
  transcriptRef: RefObject<HTMLElement | null>;
  editDraft: EditChatDraft;
}) {
  const chord = useStoreSelector((state) => state.shortcutBindings.quoteSelection);
  const [menuAt, setMenuAt] = useState<AnchorPoint | null>(null);
  // What was selected when the menu opened.
  const selected = useRef({ text: '', quote: '' });

  useEffect(() => {
    const transcript = transcriptRef.current;
    if (!transcript) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesChord(event, chord)) return;
      const text = selectedTextIn(transcript);
      if (!text) return;
      event.preventDefault();
      editDraft(transcript, withQuote(quoteOf(text)));
    };
    const onContextMenu = (event: MouseEvent) => {
      const text = selectedTextIn(transcript);
      if (!text || !(event.target instanceof Element) || hasOwnMenu(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      selected.current = { text, quote: quoteOf(text) };
      setMenuAt({ x: event.clientX, y: event.clientY });
    };
    window.addEventListener('keydown', onKeyDown);
    // Captured, so a selection that runs across a link opens this menu and not the link's.
    transcript.addEventListener('contextmenu', onContextMenu, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      transcript.removeEventListener('contextmenu', onContextMenu, true);
    };
  }, [chord, editDraft, transcriptRef]);

  return (
    <Menu
      open={menuAt !== null}
      onClose={() => {
        setMenuAt(null);
      }}
      anchorRef={transcriptRef}
      anchorPoint={menuAt ?? undefined}
      label="Selected text"
      width={200}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
    >
      <Menu.Item
        icon={Quote}
        onSelect={() => {
          editDraft(transcriptRef.current, withQuote(selected.current.quote));
        }}
      >
        Quote
        <Menu.Shortcut>{formatChord(chord)}</Menu.Shortcut>
      </Menu.Item>
      <Menu.Item
        icon={Copy}
        onSelect={() => {
          copySelection(selected.current.text);
        }}
      >
        Copy
        <Menu.Shortcut>{formatChord('Meta+C')}</Menu.Shortcut>
      </Menu.Item>
    </Menu>
  );
}

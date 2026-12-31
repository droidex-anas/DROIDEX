import { lazy, Suspense, useState, type ReactNode, type RefObject } from 'react';
import type { SkillInfo } from '@droidex/protocol';
import { joinTeam, type TeammateTags } from '../../../features/teammates/useTeammateTags';
import type { ComposerHandle } from '../../composer/ComposerEditor';
import { composerMenu, composerTrigger, menuRowKey, type MenuItem } from '../../composer/menuItems';
import { useBotEscape } from './useBotEscape';

const ComposerMenu = lazy(() => import('../../ComposerMenu'));

const NOTHING_STAGED: ReadonlySet<string> = new Set();
const NO_OTHER_ROWS = {
  commands: { provider: 'droid' as const, commands: [] },
  catalog: [],
  appTools: [],
  connectors: [],
  files: [],
  frames: [],
  components: [],
};

/** Your teammates while you type `@`. The one you pick stays in the text by name, as in Messages. */
export function useTeammateMenu(
  { tags: teammates, offers }: TeammateTags,
  text: string,
  field: RefObject<ComposerHandle | null>,
  frame: RefObject<HTMLElement | null>,
): {
  menu: ReactNode;
  /** Writes the teammate's name at the caret, as a word of its own. */
  tag: (teammate: SkillInfo) => void;
  onCaret: (caret: number) => void;
  /** Whether the menu took the key. */
  onKeyDown: (event: KeyboardEvent) => boolean;
} {
  const [caret, setCaret] = useState(text.length);
  const [picked, setPicked] = useState<{ query: string | undefined; key: string } | null>(null);
  const trigger = composerTrigger(text, caret);
  const activeKey = picked && picked.query === trigger?.query ? picked.key : null;
  const setActiveKey = (key: string) => {
    setPicked({ query: trigger?.query, key });
  };
  /** A word that opens no menu while it stands: it was picked, Escape closed it, or the draft came back with it. */
  const [closed, setClosed] = useState(
    trigger && { at: trigger.start, word: text.slice(trigger.start) },
  );
  if (closed && !text.startsWith(closed.word, closed.at)) setClosed(null);
  const { entries, rows } =
    trigger?.kind === 'file' && trigger.start !== closed?.at
      ? composerMenu(trigger, { ...NO_OTHER_ROWS, teammates, offers })
      : { entries: [], rows: [] };
  const active = Math.max(
    0,
    rows.findIndex((row) => menuRowKey(row) === activeKey),
  );

  useBotEscape(() => {
    if (trigger) setClosed({ at: trigger.start, word: text.slice(trigger.start, trigger.end) });
  }, rows.length > 0);

  const tag = ({ name }: SkillInfo) => {
    const editor = field.current;
    if (!editor) return;
    const before = text.slice(0, editor.selection().start);
    editor.insert(`${/\S$/.test(before) ? ' ' : ''}@${name} `);
  };

  const pick = (row: MenuItem) => {
    if (!trigger || row.type !== 'catalog') return;
    // The space after the name takes the place of one already there.
    field.current?.select(trigger.start, trigger.end + (text[trigger.end] === ' ' ? 1 : 0));
    tag(row.item);
    setClosed({ at: trigger.start, word: `@${row.item.name}` });
    joinTeam(row.item);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!trigger || rows.length === 0 || event.isComposing) return false;
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      const next = active + (key === 'ArrowDown' ? 1 : -1) + rows.length;
      setActiveKey(menuRowKey(rows[next % rows.length]));
    } else if (key === 'Tab' || (key === 'Enter' && !event.shiftKey)) pick(rows[active]);
    else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  const menu = (
    <Suspense fallback={null}>
      <ComposerMenu
        open={rows.length > 0}
        anchorRef={frame}
        entries={entries}
        activeKey={rows.length > 0 ? menuRowKey(rows[active]) : null}
        stagedKeys={NOTHING_STAGED}
        onHoverRow={setActiveKey}
        onRunRow={pick}
      />
    </Suspense>
  );
  return { menu, tag, onCaret: setCaret, onKeyDown };
}

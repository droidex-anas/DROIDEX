import { useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  Bold,
  Code,
  Ellipsis,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Plus,
  Quote,
  SquareCode,
  Table,
  Type,
  type IconComponent,
} from '@droidex/icons';
import type { DraftFormatAction } from '../../lib/composerFormatting';
import { countWords, type MarkdownEditorHandle } from '../markdown/MarkdownEditor';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { ITEM_HIGHLIGHT, ITEM_ROW, Menu } from '../ui/Menu';
import { PickedMark } from '../ui/PickedMark';
import { Popover } from '../ui/Popover';
import { Tooltip } from '../ui/Tooltip';
import { DocumentViewControls } from './DocumentViewControls';
import { DOC_FONT_CLASS, DOC_FONT_LABEL, useDocPreferences } from './docPreferences';

interface FormatItem {
  action: DraftFormatAction;
  icon: IconComponent;
  label: string;
}

const HEADINGS: FormatItem[] = [
  { action: 'heading1', icon: Heading1, label: 'Heading 1' },
  { action: 'heading2', icon: Heading2, label: 'Heading 2' },
  { action: 'heading3', icon: Heading3, label: 'Heading 3' },
];
const INLINE: FormatItem[] = [
  { action: 'bold', icon: Bold, label: 'Bold' },
  { action: 'italic', icon: Italic, label: 'Italic' },
  { action: 'inlineCode', icon: Code, label: 'Inline code' },
];
const LINK: FormatItem = { action: 'link', icon: Link, label: 'Link' };
const LISTS: FormatItem[] = [
  { action: 'bulletList', icon: List, label: 'Bulleted list' },
  { action: 'numberedList', icon: ListOrdered, label: 'Numbered list' },
  { action: 'taskList', icon: ListTodo, label: 'Checklist' },
];
const BLOCKS: FormatItem[] = [
  { action: 'codeBlock', icon: SquareCode, label: 'Code block' },
  { action: 'quote', icon: Quote, label: 'Quote' },
  LINK,
];

type EditorRef = RefObject<MarkdownEditorHandle | null>;

// The floating bar of docs/design-system/components/Board.md.
function FloatingBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="toolbar"
      aria-label={label}
      className="inline-flex select-none items-center gap-1 rounded-lg bg-raised p-1 shadow-sm"
      // The text keeps its selection, which is what these act on.
      onMouseDown={(event) => {
        event.preventDefault();
      }}
    >
      {children}
    </div>
  );
}

function FormatButton({ item, editorRef }: { item: FormatItem; editorRef: EditorRef }) {
  return (
    <Tooltip label={item.label} placement="top">
      <Button
        variant="ghost"
        size="sm"
        icon={item.icon}
        aria-label={item.label}
        onClick={() => {
          editorRef.current?.applyFormat(item.action);
        }}
      />
    </Tooltip>
  );
}

function FormatMenu({
  label,
  icon,
  groups,
  editorRef,
}: {
  label: string;
  icon: IconComponent;
  groups: FormatItem[][];
  editorRef: EditorRef;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip label={label} placement="top" disabled={open}>
        <Button
          ref={anchorRef}
          variant="ghost"
          size="sm"
          icon={icon}
          aria-label={label}
          aria-expanded={open}
          onClick={() => {
            setOpen((shown) => !shown);
          }}
        />
      </Tooltip>
      <Menu
        open={open}
        anchorRef={anchorRef}
        label={label}
        placement="top-start"
        width={200}
        onClose={() => {
          setOpen(false);
        }}
      >
        {groups.flatMap((group, index) => [
          ...(index > 0 ? [<Menu.Divider key={`divider-${String(index)}`} />] : []),
          ...group.map((item) => (
            <Menu.Item
              key={item.action}
              icon={item.icon}
              onSelect={() => {
                editorRef.current?.applyFormat(item.action);
              }}
            >
              {item.label}
            </Menu.Item>
          )),
        ])}
      </Menu>
    </>
  );
}

function count(amount: number, one: string): string {
  return `${amount.toLocaleString()} ${amount === 1 ? one : `${one}s`}`;
}

function ViewMenu({ text }: { text: string }) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { prefs, canZoomIn, canZoomOut, zoomIn, zoomOut, resetZoom, cycleWidth, setFontStyle } =
    useDocPreferences();
  return (
    <>
      <Tooltip label="View and word count" placement="top" disabled={open}>
        <Button
          ref={anchorRef}
          variant="ghost"
          size="sm"
          icon={Ellipsis}
          aria-label="View and word count"
          aria-expanded={open}
          onClick={() => {
            setOpen((shown) => !shown);
          }}
        />
      </Tooltip>
      <Popover
        open={open}
        anchorRef={anchorRef}
        label="View and word count"
        placement="top"
        width={240}
        onClose={() => {
          setOpen(false);
        }}
        className="space-y-2 p-1.5"
      >
        <DocumentViewControls
          scale={prefs.scale}
          width={prefs.width}
          fontStyle={prefs.fontStyle}
          canZoomOut={canZoomOut}
          canZoomIn={canZoomIn}
          onZoomOut={zoomOut}
          onZoomIn={zoomIn}
          onResetZoom={resetZoom}
          onCycleWidth={cycleWidth}
          tooltipPlacement="top"
        />
        <div>
          {(['sans', 'serif', 'mono'] as const).map((style) => (
            <button
              key={style}
              type="button"
              aria-pressed={prefs.fontStyle === style}
              onClick={() => {
                setFontStyle(style);
              }}
              className={cn(
                ITEM_ROW,
                ITEM_HIGHLIGHT.pointer,
                'cursor-pointer justify-between text-primary',
                DOC_FONT_CLASS[style],
              )}
            >
              <span>{DOC_FONT_LABEL[style]}</span>
              {prefs.fontStyle === style && <PickedMark />}
            </button>
          ))}
        </div>
        <DocLength text={text} />
      </Popover>
    </>
  );
}

// Its own component, so the words are counted only while the menu is open.
function DocLength({ text }: { text: string }) {
  return (
    <p className="px-2 pb-1 text-caption tabular-nums text-muted">
      {count(countWords(text), 'word')}, {count(text.length, 'character')}
    </p>
  );
}

/** The bar at the foot of a document; one that cannot be edited keeps its view menu. */
export function DocToolbar({
  editorRef,
  text,
  editable,
}: {
  editorRef: EditorRef;
  text: string;
  editable: boolean;
}) {
  return (
    <FloatingBar label="Document tools">
      {editable && (
        <>
          <FormatMenu
            label="Text and headings"
            icon={Type}
            groups={[HEADINGS, INLINE]}
            editorRef={editorRef}
          />
          <FormatMenu label="Lists" icon={List} groups={[LISTS]} editorRef={editorRef} />
          <FormatButton
            item={{ action: 'table', icon: Table, label: 'Table' }}
            editorRef={editorRef}
          />
          <FormatMenu label="Insert" icon={Plus} groups={[BLOCKS]} editorRef={editorRef} />
          <span className="mx-1 h-4 w-px bg-divider" aria-hidden="true" />
        </>
      )}
      <ViewMenu text={text} />
    </FloatingBar>
  );
}

/** The bar over selected text. */
export function DocSelectionBar({ editorRef }: { editorRef: EditorRef }) {
  return (
    <div className="pb-1.5">
      <FloatingBar label="Format selection">
        {[...INLINE, LINK].map((item) => (
          <FormatButton key={item.action} item={item} editorRef={editorRef} />
        ))}
      </FloatingBar>
    </div>
  );
}

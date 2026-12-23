import { useCallback } from 'react';
import { Code, FolderOpen, Terminal } from '@droidex/icons';

import { editorIcon } from '../lib/desktop';
import type { EditorId } from '../lib/editorOpen';
import { AppIcon } from './AppIcon';

// Outside the desktop app, and for the rare machine whose bundle cannot be
// read, a neutral glyph for what the target does — never a drawn brand mark.
const FALLBACK: Record<EditorId, typeof Code> = {
  vscode: Code,
  cursor: Code,
  xcode: Code,
  finder: FolderOpen,
  terminal: Terminal,
};

export function EditorIcon({ editor, size }: { editor: EditorId; size?: number }) {
  const read = useCallback(() => editorIcon(editor), [editor]);
  return <AppIcon id={`editor:${editor}`} read={read} fallback={FALLBACK[editor]} size={size} />;
}

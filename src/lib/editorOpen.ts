const APPLE = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac OS X');
const WINDOWS = typeof navigator !== 'undefined' && navigator.userAgent.includes('Windows');
const FILE_MANAGER_LABEL = APPLE ? 'Finder' : WINDOWS ? 'File Explorer' : 'Files';

const ALL_EDITOR_OPTIONS = [
  { id: 'vscode', label: 'VS Code' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'finder', label: FILE_MANAGER_LABEL },
  { id: 'terminal', label: 'Terminal' },
  { id: 'xcode', label: 'Xcode' },
] as const;

export type EditorId = (typeof ALL_EDITOR_OPTIONS)[number]['id'];
export type EditorTarget = 'codebase' | 'diff';

// Xcode cannot be installed off macOS; stored preferences still resolve it
// through the complete list so a settings file remains readable.
export const EDITOR_OPTIONS = ALL_EDITOR_OPTIONS.filter((option) => APPLE || option.id !== 'xcode');

const DEFAULT_EDITOR_STORAGE_KEY = 'droid-default-editor';
const DEFAULT_EDITOR: EditorId = 'vscode';

export function normalizeEditorId(value: unknown): EditorId {
  return ALL_EDITOR_OPTIONS.some((option) => option.id === value)
    ? (value as EditorId)
    : DEFAULT_EDITOR;
}

export function editorLabel(value: unknown): string {
  const id = normalizeEditorId(value);
  return ALL_EDITOR_OPTIONS.find((option) => option.id === id)?.label ?? 'VS Code';
}

export function getDefaultEditor(): EditorId {
  if (typeof localStorage === 'undefined') return DEFAULT_EDITOR;
  return normalizeEditorId(localStorage.getItem(DEFAULT_EDITOR_STORAGE_KEY));
}

export function setDefaultEditor(editor: EditorId): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(DEFAULT_EDITOR_STORAGE_KEY, editor);
}

import { useState, type Dispatch, type SetStateAction } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Spinner } from '../../components/ui/Spinner';
import { useEscapeLayer } from '../../components/ui/useEscapeLayer';
import { useStoreSelector } from '../../hooks/useStore';
import { toast } from '../../lib/toast';
import type { WorkspaceScope } from '../../lib/workspaces';
import { AutomationEditor } from './AutomationEditor';
import { createAutomation, showAutomationError, updateAutomation } from './client';
import {
  automationWorkspaceIssue,
  editedAutomationDraft,
  validateAutomationDraft,
} from './schedule';
import type { AutomationEditorState } from './types';

/** The editor, over the right side of the page it is on, and saving what it holds. */
export function AutomationEditorPane({
  editor,
  onEditor,
  workspaceScopes,
  workspaceScopesReady,
}: {
  editor: AutomationEditorState | null;
  onEditor: Dispatch<SetStateAction<AutomationEditorState | null>>;
  workspaceScopes: readonly WorkspaceScope[];
  workspaceScopesReady: boolean;
}) {
  const models = useStoreSelector((state) => state.models);
  const target = editor?.draft.target;
  const targetTitle = useStoreSelector((state) =>
    target?.kind === 'existing-session' ? state.sessions[target.appSessionId]?.title : undefined,
  );
  const [saving, setSaving] = useState(false);
  const reduceMotion = useReducedMotion();
  const settingsOpen = useStoreSelector((state) => state.settingsOpen);
  const [opened, setOpened] = useState<{
    id: string | null;
    as: AutomationEditorState;
    from: Element | null;
  } | null>(null);
  const id = editor?.mode === 'edit' ? editor.automation.id : null;
  if (editor && opened?.id !== id) setOpened({ id, as: editor, from: document.activeElement });
  if (!editor && opened) setOpened(null);
  const returnFocus = () => {
    if (opened?.from instanceof HTMLElement) opened.from.focus({ preventScroll: true });
  };
  const close = () => {
    onEditor(null);
    returnFocus();
  };
  // Once something is changed only its button closes it, so a stray Escape loses nothing.
  useEscapeLayer(editor !== null && editor === opened?.as && !settingsOpen, close);

  const save = async () => {
    if (!editor || saving) return;
    // Time-dependent rules (a one-time run that has since passed) can go stale
    // while the drawer stays open, so the draft is checked again before writing.
    const draft = editedAutomationDraft(editor);
    const issue =
      validateAutomationDraft(draft, models) ??
      automationWorkspaceIssue(draft, workspaceScopes, workspaceScopesReady);
    if (issue) {
      toast.error(issue);
      return;
    }
    setSaving(true);
    try {
      if (editor.mode === 'create') await createAutomation(draft);
      else await updateAutomation(editor.automation.id, draft);
      onEditor((current) => (current === editor ? null : current));
      returnFocus();
      toast.success(editor.mode === 'create' ? 'Automation created.' : 'Automation updated.');
    } catch (error) {
      showAutomationError(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <AnimatePresence initial={false}>
      {editor && (
        <motion.div
          key="automation-editor"
          initial={reduceMotion ? { opacity: 1 } : { x: 28, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={reduceMotion ? { opacity: 0 } : { x: 24, opacity: 0 }}
          transition={{ duration: reduceMotion ? 0 : 0.22, ease: [0.16, 1, 0.3, 1] }}
          className="absolute inset-y-0 right-0 z-20 w-full max-w-md"
        >
          <AutomationEditor
            key={id}
            editor={editor}
            workspaceScopes={workspaceScopes}
            workspaceScopesReady={workspaceScopesReady}
            models={models}
            saving={saving}
            targetTitle={targetTitle}
            onChange={(patch) => {
              onEditor((current) => (current ? { ...current, ...patch } : current));
            }}
            onSave={() => void save()}
            onClose={close}
          />
          {saving && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-bg/30">
              <Spinner className="size-icon-md motion-safe:animate-spin-slow text-muted" />
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

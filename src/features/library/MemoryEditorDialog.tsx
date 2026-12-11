import { useState } from 'react';
import { Lock } from '@droidex/icons';
import type { MemoryEntry, MemoryKind, MemoryScope, ProjectView } from '@droidex/protocol';
import { MarkdownEditor } from '../../components/markdown/MarkdownEditor';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../components/ui/Dialog';
import { Field, Input } from '../../components/ui/Field';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Select } from '../../components/ui/Select';
import type { WorkspaceScope } from '../../lib/workspaces';
import { MEMORY_SCOPE_META } from './libraryFormat';

interface MemoryEditorDialogProps {
  entry?: MemoryEntry | null;
  projects: readonly ProjectView[];
  workspaceScopes: readonly WorkspaceScope[];
  saving: boolean;
  onSave: (draft: {
    id?: string;
    scope: MemoryScope;
    kind: MemoryKind;
    text: string;
    whenCondition?: string;
    topics: string[];
    personal: boolean;
    workspaceKey?: string;
    workspaceLabel?: string;
    projectId?: string;
    projectTitle?: string;
  }) => Promise<void>;
  onClose: () => void;
}

function workspaceName(cwd: string): string {
  const parts = cwd.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts.at(-1) ?? cwd;
}

export function MemoryEditorDialog({
  entry,
  projects,
  workspaceScopes,
  saving,
  onSave,
  onClose,
}: MemoryEditorDialogProps) {
  const isEdit = Boolean(entry);
  const [scope, setScope] = useState<MemoryScope>(entry?.scope ?? 'preference');
  const [kind, setKind] = useState<MemoryKind>(entry?.kind ?? 'rule');
  const [textValue, setTextValue] = useState(entry?.text ?? '');
  const [whenCondition, setWhenCondition] = useState(entry?.whenCondition ?? '');
  const [topicsText, setTopicsText] = useState(entry?.topics.join(', ') ?? '');
  const [personal, setPersonal] = useState(entry?.personal ?? scope === 'profile');
  const defaultWorkspaceCwd = workspaceScopes.at(0)?.cwd ?? '';
  const defaultProjectId = projects.at(0)?.id ?? '';
  const [workspaceKey, setWorkspaceKey] = useState(entry?.workspaceKey ?? defaultWorkspaceCwd);
  const [projectId, setProjectId] = useState(entry?.projectId ?? defaultProjectId);
  const [error, setError] = useState<string | null>(null);

  const handleScopeChange = (next: MemoryScope) => {
    setScope(next);
    if (next === 'profile') {
      setKind('profile');
      setPersonal(true);
    } else if (kind === 'profile') {
      setKind('rule');
    }
  };

  const submit = async () => {
    const trimmed = textValue.trim();
    if (!trimmed) {
      setError('Write a clear rule, preference, or fact to remember.');
      return;
    }
    if (scope === 'workspace' && !workspaceKey) {
      setError('Choose a workspace for this memory.');
      return;
    }
    if (scope === 'team' && !projectId) {
      setError('Choose a team/project for this memory.');
      return;
    }
    setError(null);
    const topics = topicsText
      .split(',')
      .map((item) => item.trim().toLowerCase().replace(/^#/, ''))
      .filter(Boolean);
    const selectedProject = projects.find((project) => project.id === projectId);
    try {
      await onSave({
        id: entry?.id,
        scope,
        kind,
        text: trimmed,
        whenCondition: whenCondition.trim() || undefined,
        topics,
        personal,
        workspaceKey: scope === 'workspace' ? workspaceKey : undefined,
        workspaceLabel: scope === 'workspace' ? workspaceName(workspaceKey) : undefined,
        projectId: scope === 'team' ? projectId : undefined,
        projectTitle: scope === 'team' ? selectedProject?.title : undefined,
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save memory.');
    }
  };

  return (
    <Dialog size="content" onClose={onClose} dismissible={!saving}>
      <DialogTitle>{isEdit ? 'Edit memory' : 'Add memory'}</DialogTitle>
      <DialogBody className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="select-none text-label text-secondary">Scope</span>
            <SegmentedControl<MemoryScope>
              label="Memory scope"
              size="md"
              value={scope}
              onChange={handleScopeChange}
              options={[
                { value: 'preference', label: 'Preference' },
                { value: 'workspace', label: 'Workspace' },
                { value: 'team', label: 'Team' },
                { value: 'profile', label: 'Profile' },
              ]}
            />
            <span className="text-caption text-muted">{MEMORY_SCOPE_META[scope].description}</span>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="select-none text-label text-secondary">Type</span>
            <SegmentedControl<MemoryKind>
              label="Memory type"
              size="md"
              value={kind}
              onChange={setKind}
              options={[
                { value: 'rule', label: 'Rule' },
                { value: 'fact', label: 'Fact' },
                { value: 'profile', label: 'Profile' },
              ]}
            />
          </div>
        </div>

        {scope === 'workspace' && (
          <Field label="Workspace">
            <Select
              label="Workspace"
              value={workspaceKey}
              className="w-full"
              placement="bottom-start"
              placeholder="Choose a workspace…"
              options={workspaceScopes.map((ws) => ({
                value: ws.cwd,
                label: workspaceName(ws.cwd),
              }))}
              onChange={setWorkspaceKey}
            />
          </Field>
        )}

        {scope === 'team' && (
          <Field label="Team / Project">
            <Select
              label="Team or project"
              value={projectId}
              className="w-full"
              placement="bottom-start"
              placeholder="Choose a team…"
              options={projects.map((project) => ({
                value: project.id,
                label: project.title,
              }))}
              onChange={setProjectId}
            />
          </Field>
        )}

        <div className="flex flex-col gap-1.5">
          <span className="select-none text-label text-secondary">What to remember</span>
          <MarkdownEditor
            label="Memory statement"
            value={textValue}
            onChange={(next) => {
              setTextValue(next);
              if (error) setError(null);
            }}
            placeholder="e.g. Always run focused unit tests before pushing, and keep diffs minimal."
            variant="field"
            toolbar="compact"
            minHeightPx={116}
            maxHeightPx={220}
            maxChars={600}
            autoFocus
            disabled={saving}
            onCommit={() => {
              void submit();
            }}
          />
          {error && (
            <p role="alert" className="text-caption text-danger">
              {error}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field
            label="When condition (optional)"
            hint="Narrows when this rule applies, e.g. editing SQL migrations"
          >
            <Input
              variant="compact"
              value={whenCondition}
              onChange={(event) => {
                setWhenCondition(event.target.value);
              }}
              placeholder="Only when…"
            />
          </Field>
          <Field label="Topics (optional)" hint="Comma-separated keywords for fast recall">
            <Input
              variant="compact"
              value={topicsText}
              onChange={(event) => {
                setTopicsText(event.target.value);
              }}
              placeholder="testing, git, style"
            />
          </Field>
        </div>

        <div className="flex items-center justify-between gap-4 rounded-xl bg-elevated/60 px-4 py-3">
          <div className="flex items-start gap-2.5">
            <Lock className="mt-0.5 size-icon-sm shrink-0 text-muted" aria-hidden="true" />
            <div>
              <div className="text-body text-primary">Personal info gating</div>
              <div className="mt-0.5 text-caption text-muted">
                Kept out of the automatic session header. Agents only see it via explicit search,
                and every read is recorded in Personal log.
              </div>
            </div>
          </div>
          <Switch label="Personal info gating" checked={personal} onChange={setPersonal} />
        </div>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={saving}
          disabled={saving || !textValue.trim()}
          onClick={() => {
            void submit();
          }}
        >
          {isEdit ? 'Save changes' : 'Save memory'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

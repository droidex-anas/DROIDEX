import { WindowBar } from '../../components/ui/WindowBar';
import { X, ChatText } from '@droidex/icons';
import { useMemo, useState } from 'react';
import { BypassConfirmDialog } from '../../components/AutonomySelector';
import { ChipRow } from '../../components/composer/ChipRow';
import ComposerQuotes from '../../components/composer/ComposerQuotes';
import { FileCard } from '../../components/composer/FileCard';
import { PastedTextChip } from '../../components/composer/PastedTextChip';
import { MarkdownEditor } from '../../components/markdown/MarkdownEditor';
import { Button } from '../../components/ui/Button';
import type { WorkspaceScope } from '../../lib/workspaces';
import type { ModelInfo, AutomationSchedule } from '@droidex/protocol';
import { AutomationModelPicker } from './AutomationModelPicker';
import { SelectMenu } from './SelectMenu';
import {
  AUTOMATION_AUTONOMY_OPTIONS,
  automationWorkspaceIssue,
  changeOnceTimezone,
  editedAutomationDraft,
  supportedTimeZones,
  validateAutomationDraft,
  workspaceLabel,
} from './schedule';
import {
  EditorRow,
  ScheduleControls,
  scheduleForKind,
  useInvalidScheduleInput,
} from './ScheduleControls';
import type { AutomationDraft, AutomationEditorState } from './types';
import { Card } from '../../components/ui/Card';
import type { PastedText } from '../../lib/pastedText';
import { SectionHeader } from '../../components/ui/SectionHeader';

interface AutomationEditorProps {
  editor: AutomationEditorState;
  workspaceScopes: readonly WorkspaceScope[];
  // Saving waits for discovery so a path cannot disappear between load and edit.
  workspaceScopesReady: boolean;
  models: ModelInfo[];
  saving: boolean;
  targetTitle?: string | undefined;
  onChange: (patch: Partial<Pick<AutomationEditorState, 'draft' | 'pastedTexts'>>) => void;
  onSave: () => void;
  onClose: () => void;
}

export function AutomationEditor({
  editor,
  workspaceScopes,
  workspaceScopesReady,
  models,
  saving,
  targetTitle,
  onChange,
  onSave,
  onClose,
}: AutomationEditorProps) {
  const { draft, pastedTexts } = editor;
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);
  const pastes = pastedTexts.filter((pasted) => !pasted.quoted);
  const [invalidInput, setInvalidInput] = useInvalidScheduleInput(
    draft.schedule,
    draft.timezone,
    editor.mode === 'edit' ? editor.automation.id : 'create',
  );
  const isDelivery = draft.target.kind === 'existing-session';
  const validation = useMemo(
    () =>
      validateAutomationDraft(editedAutomationDraft(editor), models) ??
      automationWorkspaceIssue(editor.draft, workspaceScopes, workspaceScopesReady),
    [editor, models, workspaceScopes, workspaceScopesReady],
  );
  const timeZones = useMemo(
    () =>
      supportedTimeZones().map((timezone) => ({
        value: timezone,
        label: timezone
          .split('/')
          .map((part) => part.replaceAll('_', ' '))
          .join(' / '),
        keywords: timezone,
      })),
    [],
  );

  const update = <Key extends keyof AutomationDraft>(key: Key, value: AutomationDraft[Key]) => {
    onChange({ draft: { ...draft, [key]: value } });
  };
  const updatePastedText = (id: string, change: Partial<PastedText>) => {
    onChange({
      pastedTexts: pastedTexts.map((pasted) =>
        pasted.id === id ? { ...pasted, ...change } : pasted,
      ),
    });
  };
  const removePastedText = (id: string) => {
    onChange({ pastedTexts: pastedTexts.filter((pasted) => pasted.id !== id) });
  };
  const updateSchedule = (schedule: AutomationSchedule) => {
    update('schedule', schedule);
  };
  const updateTimezone = (timezone: string) => {
    if (draft.schedule.kind !== 'once') {
      update('timezone', timezone);
      return;
    }
    const result = changeOnceTimezone(draft.schedule, draft.timezone, timezone, invalidInput);
    setInvalidInput(result.invalidInput, timezone);
    onChange({ draft: { ...draft, timezone, schedule: result.schedule } });
  };

  return (
    <aside aria-busy={saving} className="flex h-full w-full flex-col bg-bg shadow-lg">
      <WindowBar />
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center justify-between px-5 pb-3 pt-2">
          <div>
            <div className="text-label text-secondary">
              {isDelivery
                ? 'Scheduled prompt'
                : editor.mode === 'create'
                  ? 'New automation'
                  : 'Edit automation'}
            </div>
            <div className="mt-0.5 text-pretty text-caption text-muted">
              {isDelivery
                ? 'Continue a conversation at the right time'
                : 'Schedule a task that runs as a DROIDEX chat'}
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            icon={X}
            aria-label="Close automation editor"
            onClick={onClose}
          />
        </div>

        <fieldset disabled={saving} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-5 pb-8">
          <input
            aria-label="Automation title"
            value={draft.title}
            onChange={(event) => {
              update('title', event.target.value);
            }}
            placeholder="Automation title"
            className="mb-4 w-full bg-transparent text-heading text-primary outline-none placeholder:text-muted"
            autoFocus
          />
          <MarkdownEditor
            label="Automation prompt"
            value={draft.prompt}
            onChange={(next) => {
              update('prompt', next);
            }}
            placeholder={
              isDelivery
                ? 'What should DROIDEX do next?'
                : 'Describe the task DROIDEX should complete each time'
            }
            variant="field"
            toolbar="compact"
            minHeightPx={152}
            maxHeightPx={320}
            disabled={saving}
          />
          <div className="-mx-1.5">
            <ComposerQuotes
              pastedTexts={pastedTexts}
              onReply={(id, reply) => {
                updatePastedText(id, { reply });
              }}
              onRemove={removePastedText}
            />
          </div>
          {pastes.length > 0 && (
            <div className="-mx-3 mt-2" role="group" aria-label="Pasted texts">
              <ChipRow count={pastes.length}>
                {pastes.map(({ id, text }) => (
                  <PastedTextChip
                    key={id}
                    text={text}
                    onChange={(edited) => {
                      updatePastedText(id, { text: edited });
                    }}
                    onRemove={() => {
                      removePastedText(id);
                    }}
                  />
                ))}
              </ChipRow>
            </div>
          )}
          {draft.files.length > 0 && (
            // The row pads itself for the composer; here its cards line up with the field.
            <div className="-mx-3 mt-2" role="group" aria-label="Scheduled attachments">
              <ChipRow count={draft.files.length}>
                {draft.files.map((path) => (
                  <FileCard
                    key={path}
                    path={path}
                    onRemove={() => {
                      update(
                        'files',
                        draft.files.filter((file) => file !== path),
                      );
                    }}
                  />
                ))}
              </ChipRow>
            </div>
          )}

          {isDelivery ? (
            <div className="mt-5 flex items-start gap-2.5 text-body text-secondary">
              <ChatText className="mt-0.5 size-icon-md shrink-0 text-muted" />
              <div className="min-w-0">
                <p className="truncate">{targetTitle ?? 'Original conversation'}</p>
                <p className="mt-1 text-caption text-muted">
                  Keeps its model, workspace, and permissions. No new chat is created.
                </p>
              </div>
            </div>
          ) : (
            <>
              <SectionHeader title="Run configuration" className="mt-6" />
              <Card>
                <EditorRow label="Model">
                  <AutomationModelPicker
                    models={models}
                    modelId={draft.modelId}
                    reasoningEffort={draft.reasoningEffort}
                    onChange={(selection) => {
                      onChange({
                        draft: {
                          ...draft,
                          modelId: selection.modelId,
                          reasoningEffort: selection.reasoningEffort,
                        },
                      });
                    }}
                  />
                </EditorRow>
                <EditorRow label="Autonomy">
                  <SelectMenu
                    value={draft.autonomy}
                    ariaLabel="Automation autonomy"
                    onChange={(value) => {
                      if (value === 'bypass' && draft.autonomy !== 'bypass') {
                        setConfirmBypassOpen(true);
                        return;
                      }
                      update('autonomy', value);
                    }}
                    options={AUTOMATION_AUTONOMY_OPTIONS}
                  />
                  {confirmBypassOpen && (
                    <BypassConfirmDialog
                      scope="automation"
                      onCancel={() => {
                        setConfirmBypassOpen(false);
                      }}
                      onConfirm={() => {
                        setConfirmBypassOpen(false);
                        update('autonomy', 'bypass');
                      }}
                    />
                  )}
                </EditorRow>
                <EditorRow label="Workspace">
                  <SelectMenu
                    value={draft.workspaceCwd ?? ''}
                    ariaLabel="Automation workspace"
                    searchable
                    width={330}
                    onChange={(value) => {
                      onChange({
                        draft: {
                          ...draft,
                          workspaceCwd: value || null,
                          executionMode: value ? draft.executionMode : 'local',
                        },
                      });
                    }}
                    options={[
                      { value: '', label: 'No workspace', detail: 'Run as a folder-less chat' },
                      ...workspaceScopes.map((scope) => ({
                        value: scope.cwd,
                        label: workspaceLabel(scope.cwd),
                        detail: scope.cwd,
                      })),
                    ]}
                  />
                </EditorRow>
                <EditorRow label="Checkout">
                  <SelectMenu
                    value={draft.executionMode}
                    ariaLabel="Automation checkout mode"
                    disabled={!draft.workspaceCwd}
                    onChange={(value) => {
                      update('executionMode', value);
                    }}
                    options={[
                      {
                        value: 'local',
                        label: 'Current workspace',
                        detail: 'Runs in the selected checkout',
                      },
                      {
                        value: 'worktree',
                        label: 'Isolated worktree',
                        detail: 'Creates a clean detached checkout for the run',
                      },
                    ]}
                  />
                </EditorRow>
              </Card>
            </>
          )}

          <SectionHeader title="Schedule" className="mt-6" />
          <Card>
            {!isDelivery && (
              <EditorRow label="Repeat">
                <SelectMenu
                  value={draft.schedule.kind}
                  ariaLabel="Automation frequency"
                  onChange={(value) => {
                    setInvalidInput(null);
                    updateSchedule(scheduleForKind(value, draft.schedule));
                  }}
                  options={[
                    { value: 'once', label: 'Once' },
                    { value: 'hourly', label: 'Hourly' },
                    { value: 'daily', label: 'Daily' },
                    { value: 'weekdays', label: 'Weekdays' },
                    { value: 'weekly', label: 'Weekly' },
                    { value: 'cron', label: 'Custom schedule' },
                  ]}
                />
              </EditorRow>
            )}
            <ScheduleControls
              schedule={draft.schedule}
              invalidInput={invalidInput}
              onInvalidInputChange={setInvalidInput}
              timezone={draft.timezone}
              onChange={updateSchedule}
            />
            <EditorRow label="Time zone">
              <SelectMenu
                value={draft.timezone}
                ariaLabel="Automation timezone"
                searchable
                width={340}
                options={timeZones}
                onChange={updateTimezone}
              />
            </EditorRow>
            <EditorRow label="Status">
              <SelectMenu
                value={draft.enabled ? 'active' : 'paused'}
                ariaLabel="Automation status"
                onChange={(value) => {
                  update('enabled', value === 'active');
                }}
                options={[
                  { value: 'active', label: 'Active', detail: 'Runs at the scheduled time' },
                  {
                    value: 'paused',
                    label: 'Paused',
                    detail: 'Keeps the automation without running it',
                  },
                ]}
              />
            </EditorRow>
          </Card>

          <div className="mt-4 rounded-lg bg-surface/25 px-3 py-2.5 text-pretty text-caption text-muted">
            {isDelivery
              ? 'Sends once, after any active turn finishes. Delivered means the conversation accepted the prompt, not that the agent finished its work. Attachments are saved copies.'
              : 'Every run opens as a background chat. Open it here to follow its progress.'}{' '}
            If DROIDEX is asleep or closed at the scheduled time, it catches up when available
            again.
          </div>
        </fieldset>

        <div className="flex flex-col px-5 py-4">
          {validation && <p className="mb-2 text-caption text-muted">{validation}</p>}
          <Button
            variant="primary"
            size="md"
            className="ml-auto"
            onClick={() => {
              if (!saving && !validation && !invalidInput) onSave();
            }}
            disabled={saving || Boolean(validation) || Boolean(invalidInput)}
          >
            {saving ? 'Saving…' : editor.mode === 'create' ? 'Create automation' : 'Save changes'}
          </Button>
        </div>
      </div>
    </aside>
  );
}

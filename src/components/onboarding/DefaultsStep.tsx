import { useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from '@droidex/icons';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { EDITOR_OPTIONS, type EditorId } from '../../lib/editorOpen';
import type { ProviderKind } from '@droidex/protocol';
import { EditorIcon } from '../EditorIcon';
import { ModelIcon } from '../ModelIcon';
import { SettingRow } from '../settingsKit';
import { Switch } from '../Switch';
import { Button } from '../ui/Button';
import { Menu } from '../ui/Menu';
import { canStartChats, type AgentStatus, type AgentStatuses } from './agents';
import { StepHeader } from './StepHeader';

export interface Defaults {
  editor: EditorId;
  /** The agent a new chat starts on. */
  draftAgent: ProviderKind;
  cliAutoUpdate: boolean;
  harnessCliAutoUpdate: boolean;
  appAutoUpdate: boolean;
}

const OPEN_FILES_IN = 'Open files in';
const START_ON = 'New chats start on';

interface PickerOption<T extends string> {
  value: T;
  label: string;
  icon: (size: number) => ReactNode;
  /** Why the option can't be picked; set, it disables the option. */
  disabledReason?: string | undefined;
}

function DefaultPicker<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly PickerOption<T>[];
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const picked = options.find((option) => option.value === value);
  return (
    <>
      <Button
        ref={buttonRef}
        variant="secondary"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}: ${picked?.label ?? 'None'}`}
        onClick={() => {
          setOpen((shown) => !shown);
        }}
      >
        <span className="flex items-center gap-1.5 whitespace-nowrap">
          {picked?.icon(14)}
          {picked?.label ?? 'Choose'}
          <ChevronDown className="size-icon-sm" aria-hidden="true" />
        </span>
      </Button>
      <Menu
        open={open}
        onClose={() => {
          setOpen(false);
        }}
        anchorRef={buttonRef}
        label={label}
      >
        {options.map((option) => (
          <Menu.Item
            key={option.value}
            checked={option.value === value}
            disabled={option.disabledReason !== undefined}
            title={option.disabledReason}
            onSelect={() => {
              onChange(option.value);
            }}
          >
            {option.icon(16)}
            <span className="flex-1">{option.label}</span>
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}

function harnessUpdatesLabel(chosen: readonly ProviderKind[]): string {
  const harnesses = chosen.filter((agent) => agent !== 'droid');
  if (harnesses.length === 1) return `Keep ${PROVIDER_LABELS[harnesses[0]]} up to date`;
  return `Keep your ${chosen.includes('droid') ? 'other ' : ''}agent CLIs up to date`;
}

function unreadyReason(agent: ProviderKind, status: AgentStatus): string | undefined {
  if (canStartChats(status)) return undefined;
  const label = PROVIDER_LABELS[agent];
  switch (status.state) {
    case 'checking':
      return `Checking ${label}`;
    case 'missing':
      return `${label} isn't installed yet`;
    case 'unavailable':
      return status.reason;
    default:
      return `${label} needs a sign-in first`;
  }
}

export function DefaultsStep({
  values,
  chosen,
  statuses,
  installedEditors,
  onChange,
}: {
  values: Defaults;
  chosen: readonly ProviderKind[];
  statuses: AgentStatuses;
  installedEditors: readonly EditorId[];
  onChange: (patch: Partial<Defaults>) => void;
}) {
  const updatesLabel = harnessUpdatesLabel(chosen);
  return (
    <div className="flex flex-col">
      <StepHeader
        title="Make it yours"
        sub="A few defaults to start with. Change any of them later in Settings."
      />
      <div
        className="droid-rise ob-well mt-7 flex flex-col py-1"
        style={{ animationDelay: '100ms' }}
      >
        <SettingRow label={START_ON} description="Pick another for any chat from the composer.">
          <DefaultPicker
            label={START_ON}
            value={values.draftAgent}
            options={chosen.map((agent) => ({
              value: agent,
              label: PROVIDER_LABELS[agent],
              icon: (size) => <ModelIcon provider={PROVIDER_MARKS[agent]} size={size} />,
              disabledReason: unreadyReason(agent, statuses[agent]),
            }))}
            onChange={(draftAgent) => {
              onChange({ draftAgent });
            }}
          />
        </SettingRow>
        <SettingRow label={OPEN_FILES_IN} description="Used when you open a file or a diff.">
          <DefaultPicker
            label={OPEN_FILES_IN}
            value={values.editor}
            options={EDITOR_OPTIONS.map(({ id, label }) => ({
              value: id,
              label,
              icon: (size) => <EditorIcon editor={id} size={size} />,
              // An empty list means it couldn't be read, not that there are none.
              disabledReason:
                installedEditors.length === 0 || installedEditors.includes(id)
                  ? undefined
                  : 'Not installed on this Mac',
            }))}
            onChange={(editor) => {
              onChange({ editor });
            }}
          />
        </SettingRow>
        {chosen.includes('droid') && (
          <SettingRow
            switchControl
            label="Keep the Droid CLI up to date"
            description="Updates quietly when DROIDEX starts."
          >
            <Switch
              label="Keep the Droid CLI up to date"
              checked={values.cliAutoUpdate}
              onChange={(cliAutoUpdate) => {
                onChange({ cliAutoUpdate });
              }}
            />
          </SettingRow>
        )}
        {chosen.some((agent) => agent !== 'droid') && (
          <SettingRow
            switchControl
            label={updatesLabel}
            description="Each updates through its own installer."
          >
            <Switch
              label={updatesLabel}
              checked={values.harnessCliAutoUpdate}
              onChange={(harnessCliAutoUpdate) => {
                onChange({ harnessCliAutoUpdate });
              }}
            />
          </SettingRow>
        )}
        <SettingRow
          switchControl
          label="Keep DROIDEX up to date"
          description="New versions install when you restart or quit."
        >
          <Switch
            label="Keep DROIDEX up to date"
            checked={values.appAutoUpdate}
            onChange={(appAutoUpdate) => {
              onChange({ appAutoUpdate });
            }}
          />
        </SettingRow>
      </div>
    </div>
  );
}

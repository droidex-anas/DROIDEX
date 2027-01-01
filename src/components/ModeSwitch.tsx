import { Switch } from './Switch';

/** A mode of the model under the effort slider: its name, what it costs, and its switch. */
export function ModeSwitch({
  label,
  hint,
  on,
  disabled = false,
  onChange,
}: {
  label: string;
  hint: string;
  on: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div
          className={`text-body transition-colors ${on ? 'text-ultra' : disabled ? 'text-muted' : 'text-primary'}`}
        >
          {label}
        </div>
        <div className="text-caption text-muted">{hint}</div>
      </div>
      <Switch
        label={label}
        description={hint}
        checked={on}
        disabled={disabled}
        onChange={onChange}
      />
    </div>
  );
}

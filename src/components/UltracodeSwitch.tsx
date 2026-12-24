import { Switch } from './Switch';

// Ultracode sits under the effort slider as its own switch, because it runs on
// top of whichever level is picked. A model that cannot run it grays the switch
// out and says why; the chat's choice waits for a model that can.
export function UltracodeSwitch({
  on,
  blockedReason,
  onChange,
}: {
  on: boolean;
  blockedReason: string | undefined;
  onChange: (next: boolean) => void;
}) {
  const blocked = blockedReason !== undefined;
  const running = on && !blocked;
  const hint = blockedReason ?? 'Plans big tasks as workflows of agents. Uses your limits faster.';
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div
          className={`text-body transition-colors ${running ? 'text-ultra' : blocked ? 'text-muted' : 'text-primary'}`}
        >
          Ultracode
        </div>
        <div className="text-caption text-muted">{hint}</div>
      </div>
      <Switch
        label="Ultracode"
        description={hint}
        checked={running}
        disabled={blocked}
        onChange={onChange}
      />
    </div>
  );
}

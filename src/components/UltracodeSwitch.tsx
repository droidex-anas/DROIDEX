import { ModeSwitch } from './ModeSwitch';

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
  return (
    <ModeSwitch
      label="Ultracode"
      hint={blockedReason ?? 'Plans big tasks as workflows of agents. Uses your limits faster.'}
      on={on && !blocked}
      disabled={blocked}
      onChange={onChange}
    />
  );
}

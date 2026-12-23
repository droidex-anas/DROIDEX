import { AGENT_CURSORS, type AgentCursorLook } from '@droidex/protocol';
import { setAgentCursor } from '../../lib/commands';
import { cursorPicture } from '../AgentCursor';
import { SettingRow } from '../settingsKit';
import { Card } from '../ui/Card';
import { SectionHeader } from '../ui/SectionHeader';
import { SegmentedControl } from '../ui/SegmentedControl';

const LABELS: Record<AgentCursorLook, string> = {
  droidex: 'Glow',
  blue: 'Blue',
  lavender: 'Lavender',
  light: 'White edge',
};
const LOOKS = AGENT_CURSORS.map((value) => ({
  value,
  label: LABELS[value],
  // Its empty edge is tucked in.
  mark: <img src={cursorPicture(value)} alt="" className="-m-2 size-9 max-w-none" />,
}));

/** How the agents' cursor looks over the user's apps and on web pages. */
export function CursorLook({ value }: { value: AgentCursorLook }) {
  return (
    <section className="mt-8">
      <SectionHeader title="Agent cursor" />
      <Card>
        <SettingRow
          label={LABELS[value]}
          description="How an agent’s cursor looks over your apps and on web pages. Agents that work at the same time get different ones."
        >
          <SegmentedControl
            size="md"
            label="Agent cursor"
            options={LOOKS}
            value={value}
            onChange={setAgentCursor}
          />
        </SettingRow>
      </Card>
    </section>
  );
}

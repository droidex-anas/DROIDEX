import { AGENT_CURSOR_ARROWS, AGENT_CURSORS, type AgentCursorLook } from '@droidex/protocol';
import { setAgentCursor } from '../../lib/commands';
import design from '../browser/browserAgentCursorDesign.json';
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
  mark: <CursorMark look={value} />,
}));

/** How the agents' cursor looks over the user's apps. */
export function CursorLook({ value }: { value: AgentCursorLook }) {
  return (
    <section className="mt-8">
      <SectionHeader title="Agent cursor" />
      <Card>
        <SettingRow
          label={LABELS[value]}
          description="How an agent’s cursor looks over your apps. Agents that work at the same time get different ones."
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

function CursorMark({ look }: { look: AgentCursorLook }) {
  const glow = design.styles.droidex;
  const { fill, rim } =
    look === 'droidex' ? { fill: glow.fill, rim: glow.stroke } : AGENT_CURSOR_ARROWS[look];
  return (
    <svg
      viewBox={`0 0 ${String(design.viewBoxSize)} ${String(design.viewBoxSize)}`}
      width={18}
      height={18}
      aria-hidden
      style={{ filter: look === 'droidex' ? glow.iconFilter : undefined }}
    >
      <path d={design.path} fill={fill} stroke={rim} strokeWidth={design.strokeWidth} />
    </svg>
  );
}

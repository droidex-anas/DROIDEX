import { SettingRow } from '../../components/settingsKit';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/Page';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { useStoreSelector } from '../../hooks/useStore';
import { configureSuggestions } from '../../lib/commands';
import { SuggestedTaskSettings } from './SuggestedTaskSettings';

const PREDICTION_SUPPORT: readonly { harnesses: string; support: string }[] = [
  {
    harnesses: 'Claude Code',
    support:
      'Makes them itself, on your Claude account. It skips the first reply in a chat and stops near your usage limit.',
  },
  { harnesses: 'Codex', support: 'One short request after each reply, on your Codex account.' },
  { harnesses: 'Droid, Devin and OpenCode', support: 'Not available.' },
];

export function SuggestionsSettings({ onOpenMemory }: { onOpenMemory: () => void }) {
  const settings = useStoreSelector((state) => state.suggestionSettings);
  return (
    <>
      <PageHeader
        title="Suggestions"
        description="Suggestions only fill the composer. Nothing is sent until you send it."
      />
      <Card className="mb-8">
        <SettingRow
          label="Prompt predictions"
          description="After a reply, shows what you might type next in the empty composer. Press Tab to use it or Escape to dismiss it. Turning this off stops the requests too."
        >
          <Switch
            label="Prompt predictions"
            checked={settings?.predictions ?? false}
            disabled={!settings}
            onChange={(predictions) => {
              configureSuggestions({ predictions });
            }}
          />
        </SettingRow>
      </Card>
      <SectionHeader title="Predictions by harness" />
      <Card className="mb-8">
        {PREDICTION_SUPPORT.map(({ harnesses, support }) => (
          <SettingRow key={harnesses} label={harnesses} description={support}>
            {null}
          </SettingRow>
        ))}
      </Card>
      <SuggestedTaskSettings />
      <SectionHeader title="Memory" />
      <Card className="mb-8">
        <SettingRow
          label="Memory upkeep"
          description="Learning from finished chats and tidying use one small model that you choose. They have their own switches, in Personalisation."
        >
          <Button size="sm" onClick={onOpenMemory}>
            Choose model
          </Button>
        </SettingRow>
      </Card>
    </>
  );
}

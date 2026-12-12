// Settings → Configuration → Transcript: the three-stop tool-activity density
// slider plus the inline-diffs switch, with a live preview rendered through the
// same transcript row components the chat feed uses. Both settings are
// render-only feed props, so changes apply live without a restart.

import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import type { TranscriptEvent } from '@droidex/protocol';
import type { ToolActivityDensity, ToolActivitySettings } from '../lib/toolActivity';
import { SettingRow } from './settingsKit';
import { Switch } from './Switch';
import { DiffGroup, ToolGroupItem } from './transcript/groups';
import type { FeedChange } from './chatFeed';
import { Card } from './ui/Card';
import { SectionHeader } from './ui/SectionHeader';

const DENSITY_STOPS: { value: ToolActivityDensity; label: string; hint: string }[] = [
  { value: 'compact', label: 'Compact', hint: 'One line per run; expand it for the tools.' },
  { value: 'balanced', label: 'Balanced', hint: 'One line per tool; expand a line for output.' },
  { value: 'detailed', label: 'Detailed', hint: 'Commands and output stay visible.' },
];

const PREVIEW_BASE = {
  appSessionId: 'tool-activity-preview',
  sourceSessionId: 'tool-activity-preview',
  role: 'primary' as const,
  ts: 0,
};

const previewRead = (id: string, path: string): TranscriptEvent[] => [
  {
    id: `${id}-call`,
    ...PREVIEW_BASE,
    kind: 'tool_call',
    toolName: 'Read',
    toolArgs: { file_path: path },
    toolUseId: id,
  },
  {
    id: `${id}-result`,
    ...PREVIEW_BASE,
    kind: 'tool_result',
    toolUseId: id,
    text: `// ${path}`,
  },
];

const PREVIEW_TOOL_EVENTS: TranscriptEvent[] = [
  // A burst of reads merges into a single "Read 6 files" row whose chip rail
  // folds past the first four.
  ...previewRead('preview-burst-1', 'src/main.tsx'),
  ...previewRead('preview-burst-2', 'src/lib/store.ts'),
  ...previewRead('preview-burst-3', 'src/lib/themeTokens.ts'),
  ...previewRead('preview-burst-4', 'src/components/chat.tsx'),
  ...previewRead('preview-burst-5', 'src/components/transcript/rows.tsx'),
  ...previewRead('preview-burst-6', 'src/lib/tools.tsx'),
  // A command between the burst and the search keeps them as separate rows.
  {
    id: 'preview-exec-call',
    ...PREVIEW_BASE,
    kind: 'tool_call',
    toolName: 'Bash',
    toolArgs: { command: 'npm test' },
  },
  {
    id: 'preview-exec-result',
    ...PREVIEW_BASE,
    kind: 'tool_result',
    text: '✓ 42 tests passed in 3.2s',
  },
  {
    id: 'preview-grep-call',
    ...PREVIEW_BASE,
    kind: 'tool_call',
    toolName: 'Grep',
    toolArgs: { pattern: 'density' },
  },
  {
    id: 'preview-grep-result',
    ...PREVIEW_BASE,
    kind: 'tool_result',
    text: [
      'src/lib/toolActivity.ts:7:  density,',
      'src/components/ToolActivitySettings.tsx:40:  density,',
      'src/components/transcript/rows.tsx:12:  density,',
      'src/components/transcript/groups.tsx:31:  density,',
      'src/components/transcript/toolFilesCard.tsx:58:  density,',
      'src/lib/themeTokens.ts:103:  density,',
      'src/hooks/useStore.tsx:912:  density,',
    ].join('\n'),
  },
  {
    id: 'preview-skill-call',
    ...PREVIEW_BASE,
    kind: 'tool_call',
    toolName: 'Skill',
    toolArgs: { skill: 'review', args: 'src/auth' },
  },
  {
    id: 'preview-skill-result',
    ...PREVIEW_BASE,
    kind: 'tool_result',
    text: 'Reviewed the changes in src/auth and reported findings.',
  },
];

const PREVIEW_DIFF: FeedChange[] = [
  {
    event: { id: 'preview-diff', ...PREVIEW_BASE, kind: 'tool_call', toolName: 'Edit' },
    change: {
      path: 'src/app.tsx',
      verb: 'edit',
      added: 1,
      removed: 1,
      ops: [
        { type: 'ctx', text: 'export function App() {' },
        { type: 'del', text: '  return <OldShell />;' },
        { type: 'add', text: '  return <NewShell density={density} />;' },
        { type: 'ctx', text: '}' },
      ],
    },
  },
];

export function ToolActivitySettings() {
  const dispatch = useStoreDispatch();
  const settings = useStoreSelector((s) => s.toolActivity);
  const update = (patch: Partial<ToolActivitySettings>) => {
    dispatch({ type: 'SET_TOOL_ACTIVITY', settings: { ...settings, ...patch } });
  };
  const stopIndex = Math.max(
    0,
    DENSITY_STOPS.findIndex((s) => s.value === settings.density),
  );
  const current = DENSITY_STOPS[stopIndex];

  return (
    <Card className="mb-8">
      <div className="px-4 py-3.5">
        <div className="text-body text-primary">Tool activity</div>
        <div className="mt-0.5 text-caption text-pretty text-muted">
          How much working detail the transcript shows. {current.hint}
        </div>
        <input
          type="range"
          min={0}
          max={DENSITY_STOPS.length - 1}
          step={1}
          value={stopIndex}
          aria-label="Tool activity density"
          aria-valuetext={current.label}
          onChange={(e) => {
            const stop = DENSITY_STOPS.at(Number(e.target.value));
            if (stop) update({ density: stop.value });
          }}
          className="mt-3 h-1 w-full cursor-pointer rounded-full"
          style={{ accentColor: 'var(--accent)' }}
        />
        <div className="mt-1 flex justify-between">
          {DENSITY_STOPS.map((stop) => (
            <button
              key={stop.value}
              type="button"
              onClick={() => {
                update({ density: stop.value });
              }}
              aria-pressed={stop.value === settings.density}
              className={`text-caption transition-colors ${
                stop.value === settings.density
                  ? 'font-medium text-primary'
                  : 'text-muted hover:text-secondary'
              }`}
            >
              {stop.label}
            </button>
          ))}
        </div>
      </div>
      <SettingRow
        switchControl
        label="Inline code diffs"
        description="Expand file edits directly in the transcript."
      >
        <Switch
          label="Inline code diffs"
          checked={settings.inlineDiffs}
          onChange={(checked) => {
            update({ inlineDiffs: checked });
          }}
        />
      </SettingRow>
      <div className="px-4 py-3.5">
        <SectionHeader title="Preview" />
        {/* Remount on any change so disclosure state re-initializes from the
            new defaults and the preview always reflects the pending setting. */}
        <div
          key={`${settings.density}:${String(settings.inlineDiffs)}`}
          className="space-y-3 rounded-md bg-bg p-3"
        >
          <ToolGroupItem events={PREVIEW_TOOL_EVENTS} density={settings.density} />
          <DiffGroup changes={PREVIEW_DIFF} inlineDiffs={settings.inlineDiffs} />
        </div>
      </div>
    </Card>
  );
}

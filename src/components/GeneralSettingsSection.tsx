import { ChevronDown, Plus, X } from '@droidex/icons';
import { memo, useCallback, useRef, useState } from 'react';
import type { ModelInfo } from '@droidex/protocol';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { useViewportLayout } from '../hooks/useViewportLayout';
import type { DiffStyle } from '../hooks/persistedThemePreferences';
import { diffPaletteForTheme } from '../lib/diffTheme';
import { searchModels } from '../lib/modelSearch';
import { applyTheme, resolveScheme } from '../lib/theme';
import { ModelIcon, providerOf } from './ModelIcon';
import { Dropdown, PreviewCard, SettingRow } from './settingsKit';
import { cn } from './ui/cn';
import { Select, type SelectOption } from './ui/Select';
import { HardwareAccelerationSetting } from './HardwareAccelerationSetting';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
import { PageHeader } from './ui/Page';
import { Popover } from './ui/Popover';
import { Card } from './ui/Card';
import { PickedMark } from './ui/PickedMark';
import { SectionHeader } from './ui/SectionHeader';
import { ITEM_HIGHLIGHT, ITEM_ROW } from './ui/Menu';

/* ── compaction token limit helpers ── */
// Format a raw token count for display: 200000 → "200K", 1500000 → "1.5M".
function formatTokenLimit(n: number): string {
  if (n >= 1_000_000) return `${String(Number((n / 1_000_000).toFixed(2)))}M`;
  if (n >= 1_000) return `${String(Number((n / 1_000).toFixed(2)))}K`;
  return String(n);
}

const TOKEN_PRESETS = [
  100_000, 200_000, 250_000, 300_000, 400_000, 500_000, 600_000, 700_000, 800_000, 900_000,
  1_000_000,
];
const RECOMMENDED_LIMIT = 250_000;

/* ── voice ── */
// Codex names its own realtime voices, and it only answers while a chat is live,
// so Settings offers the ones it last reported. A voice chosen before, and no
// longer offered, stays in the list rather than reading as no choice at all.
function voiceOptions(known: string[], chosen: string): SelectOption<string>[] {
  const voices = chosen && !known.includes(chosen) ? [...known, chosen] : known;
  return [
    { value: '', label: 'Harness default' },
    ...voices.map((voice) => ({
      value: voice,
      label: voice.charAt(0).toUpperCase() + voice.slice(1),
    })),
  ];
}

// Themed preset picker for compaction token limits. Empty/"Factory default"
// lets Droid use its model-dependent compaction threshold.
function TokenLimitSelect({
  value,
  onSelect,
  width,
}: {
  value?: number;
  onSelect: (n?: number) => void;
  width?: string;
}) {
  const limits =
    value === undefined || TOKEN_PRESETS.includes(value)
      ? TOKEN_PRESETS
      : [value, ...TOKEN_PRESETS];

  return (
    <Select
      label="Compaction token limit"
      value={value === undefined ? '' : String(value)}
      className={width}
      options={[
        { value: '', label: 'Factory default' },
        ...limits.map((limit) => ({
          value: String(limit),
          label: `${formatTokenLimit(limit)}${limit === RECOMMENDED_LIMIT ? ' (recommended)' : ''}`,
        })),
      ]}
      onChange={(next) => {
        onSelect(next === '' ? undefined : Number(next));
      }}
    />
  );
}

/* ── compaction model picker (collapsed trigger + searchable popover) ── */
const CompactionModelOption = memo(function CompactionModelOption({
  id,
  label,
  sub,
  active,
  model,
  onSelect,
}: {
  id: string;
  label: string;
  sub?: string;
  active: boolean;
  model?: ModelInfo;
  onSelect: (id: string) => void;
}) {
  const unavailableReason = model?.unavailableReason;
  return (
    <button
      type="button"
      aria-disabled={unavailableReason !== undefined}
      title={unavailableReason}
      onClick={() => {
        if (!unavailableReason) onSelect(id);
      }}
      className={cn(ITEM_ROW, !unavailableReason && ITEM_HIGHLIGHT.pointer)}
    >
      {model && <ModelIcon provider={providerOf(model, id)} size={16} />}
      <div className="min-w-0 flex-1">
        <div className="truncate text-body text-primary">{label}</div>
        {sub && <div className="truncate text-caption text-muted">{sub}</div>}
      </div>
      {active && <PickedMark />}
    </button>
  );
});

function CompactionModelPicker({
  selected,
  models,
  onSelect,
}: {
  selected: string;
  models: ModelInfo[];
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
  }, []);

  const isCurrent = selected === 'current-model';
  const selModel = isCurrent ? undefined : models.find((m) => m.id === selected);
  const label = isCurrent ? 'Current model' : (selModel?.displayName ?? selected);

  const filtered = searchModels(models, query);

  const choose = useCallback(
    (id: string) => {
      onSelect(id);
      close();
    },
    [onSelect, close],
  );

  return (
    <div className="shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (open) close();
          else setOpen(true);
        }}
        className={`flex h-control-md w-52 shrink-0 select-none items-center gap-2 rounded-md px-3 text-body text-primary transition-colors duration-150 ease-out ${
          open ? 'bg-active' : 'bg-elevated hover:bg-active'
        }`}
      >
        {!isCurrent && <ModelIcon provider={providerOf(selModel, selected)} size={14} />}
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        <ChevronDown
          aria-hidden="true"
          className={`size-icon-sm shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      <Popover
        open={open}
        onClose={close}
        anchorRef={triggerRef}
        label="Compaction model"
        width={288}
      >
        <div className="p-1.5">
          <Input
            autoFocus
            aria-label="Search models"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            placeholder="Search models…"
            spellCheck={false}
          />
        </div>
        <div className="min-h-0 overflow-y-auto pb-1.5 pl-1.5">
          <CompactionModelOption
            id="current-model"
            label="Current model"
            sub="Use whatever model the session runs"
            active={isCurrent}
            onSelect={choose}
          />
          {filtered.map((m) => (
            <CompactionModelOption
              key={m.id}
              id={m.id}
              label={m.displayName}
              sub={m.provider}
              active={selected === m.id}
              model={m}
              onSelect={choose}
            />
          ))}
          {filtered.length === 0 && (
            <div className="px-2 py-4 text-center text-body text-muted">No models match.</div>
          )}
        </div>
      </Popover>
    </div>
  );
}

/* ── general content ── */

// The diff skin picker shows the treatment itself rather than naming it: a
// miniature patch per style, painted with that style's real palette in the
// scheme the app is in, so the choice is what the user will actually read.
function DiffSkinPreview({ style, isDark }: { style: DiffStyle; isDark: boolean }) {
  const palette = diffPaletteForTheme(isDark, style);
  const rows: { gutter: string; fg: string; bg: string; sign: string; text: string }[] = [
    {
      gutter: '',
      fg: 'var(--droid-text-muted)',
      bg: 'transparent',
      sign: ' ',
      text: 'return items',
    },
    {
      gutter: palette.delGutter,
      fg: palette.delFg,
      bg: palette.delBg,
      sign: '−',
      text: 'filter(items)',
    },
    {
      gutter: palette.addGutter,
      fg: palette.addFg,
      bg: palette.addBg,
      sign: '+',
      text: 'sort(items)',
    },
  ];
  return (
    <div aria-hidden className="bg-bg font-mono text-caption leading-6">
      <div className="px-1.5" style={{ background: palette.hunkBg, color: palette.hunkFg }}>
        @@ -1,3 +1,3 @@
      </div>
      {rows.map((row) => (
        <div key={row.text} className="flex" style={{ background: row.bg }}>
          <span
            className="w-7 shrink-0 px-1 text-right tabular-nums"
            style={{ background: row.gutter, color: row.fg }}
          >
            {row.sign}
          </span>
          <span className="truncate px-1.5" style={{ color: row.fg }}>
            {row.text}
          </span>
        </div>
      ))}
    </div>
  );
}

function DiffSkinPicker({
  value,
  isDark,
  onChange,
}: {
  value: DiffStyle;
  isDark: boolean;
  onChange: (style: DiffStyle) => void;
}) {
  const options: { value: DiffStyle; label: string }[] = [
    { value: 'soft', label: 'Soft' },
    { value: 'focused', label: 'Focused' },
  ];
  return (
    <div role="radiogroup" aria-label="Diff theme" className="grid grid-cols-2 gap-3 px-4 pb-4">
      {options.map((option) => (
        <PreviewCard
          key={option.value}
          radio
          label={option.label}
          active={option.value === value}
          onClick={() => {
            onChange(option.value);
          }}
        >
          <DiffSkinPreview style={option.value} isDark={isDark} />
        </PreviewCard>
      ))}
    </div>
  );
}

export function GeneralSettingsSection() {
  const dispatch = useStoreDispatch();
  const state = useStoreSelector(
    (current) => ({
      compactionModel: current.compactionModel,
      compactionTokenLimit: current.compactionTokenLimit,
      compactionTokenLimitPerModel: current.compactionTokenLimitPerModel,
      models: current.models,
      locale: current.locale,
      liveEnterBehavior: current.liveEnterBehavior,
      imagePasteQuality: current.imagePasteQuality,
      defaultVoice: current.defaultVoice,
      knownVoices: current.knownVoices,
      narrationMode: current.narrationMode,
      diffView: current.diffView,
      theme: current.theme,
    }),
    shallowEqual,
  );
  const selected = state.compactionModel || 'current-model';
  const { touch } = useViewportLayout();

  const setCompaction = (value: string) => {
    dispatch({ type: 'SET_COMPACTION_MODEL_GLOBAL', compactionModel: value });
  };

  const setGlobalLimit = (limit?: number) => {
    dispatch({ type: 'SET_COMPACTION_TOKEN_LIMIT_GLOBAL', limit });
  };

  const setModelLimit = (modelId: string, limit?: number) => {
    dispatch({ type: 'SET_COMPACTION_TOKEN_LIMIT_FOR_MODEL', modelId, limit });
  };

  const overrideEntries = Object.entries(state.compactionTokenLimitPerModel);
  const availableForOverride = state.models.filter(
    (m) => !(m.id in state.compactionTokenLimitPerModel),
  );
  const modelLabel = (id: string) => state.models.find((m) => m.id === id)?.displayName ?? id;
  const defaultLimitLabel =
    state.compactionTokenLimit !== undefined
      ? `the ${formatTokenLimit(state.compactionTokenLimit)}-token default limit`
      : "Factory's model-dependent default limit";

  return (
    <div>
      <PageHeader title="General" description="Defaults that apply across chats." />

      <Card className="mb-8">
        <SettingRow label="Language">
          <Select
            label="Language"
            value={state.locale}
            options={[
              { value: 'en', label: 'English' },
              { value: 'zh-CN', label: '简体中文' },
            ]}
            onChange={(locale) => {
              dispatch({ type: 'SET_LOCALE', locale });
            }}
          />
        </SettingRow>
      </Card>

      <SectionHeader title="Composer" />
      <Card className="mb-8">
        <SettingRow
          label="Enter while working"
          description={`What Enter does while the agent works. Steer hands the message to the agent at its next step; Queue sends it after the turn. ${
            touch ? 'Press and hold Send for the other.' : 'Cmd/Ctrl+Enter does the other.'
          }`}
        >
          <Select
            label="Enter while working"
            value={state.liveEnterBehavior}
            options={[
              { value: 'steer', label: 'Steer message' },
              { value: 'queue', label: 'Queue message' },
            ]}
            onChange={(behavior) => {
              dispatch({ type: 'SET_LIVE_ENTER_BEHAVIOR', behavior });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Image paste quality"
          description="How pasted or dropped images are encoded for the model. Original keeps the exact pixels; smaller tiers save context tokens."
        >
          <Select
            label="Image paste quality"
            value={state.imagePasteQuality}
            options={[
              { value: 'original', label: 'Original · exact bytes' },
              { value: 'high', label: 'High · 2048px PNG' },
              { value: 'compact', label: 'Compact · 1568px JPEG' },
            ]}
            onChange={(quality) => {
              dispatch({ type: 'SET_IMAGE_PASTE_QUALITY', quality });
            }}
          />
        </SettingRow>
      </Card>

      <SectionHeader title="Voice mode" />
      <Card className="mb-8">
        <SettingRow
          label="Voice"
          description="Which voice speaks in voice mode. The harness offers the list; leave this on its default to take whichever voice it picks."
        >
          <Select
            label="Voice"
            value={state.defaultVoice}
            options={voiceOptions(state.knownVoices, state.defaultVoice)}
            onChange={(voice) => {
              dispatch({ type: 'SET_DEFAULT_VOICE', voice });
            }}
          />
        </SettingRow>
        <SettingRow
          label="While it works"
          description="What you hear once a spoken request starts a turn — a short acknowledgement, or a running account of the work."
        >
          <Select
            label="While it works"
            value={state.narrationMode}
            options={[
              { value: 'brief', label: 'Brief acknowledgement' },
              { value: 'commentary', label: 'Narrate the work' },
            ]}
            onChange={(mode) => {
              dispatch({ type: 'SET_NARRATION_MODE', mode });
            }}
          />
        </SettingRow>
      </Card>

      <SectionHeader title="Diff display" />
      <Card className="mb-8">
        <SettingRow
          label="Diff view"
          description="How file diffs render in the Review tab — one column or side-by-side."
        >
          <Select
            label="Diff view"
            value={state.diffView}
            options={[
              { value: 'unified', label: 'Unified' },
              { value: 'split', label: 'Split' },
            ]}
            onChange={(mode) => {
              dispatch({ type: 'SET_DIFF_VIEW', mode });
            }}
          />
        </SettingRow>
        <SettingRow
          label="Diff theme"
          description="Choose a softer GitHub-style tint or a stronger focused change treatment."
        />
        <DiffSkinPicker
          value={state.theme.diffStyle}
          isDark={resolveScheme(state.theme.mode) === 'dark'}
          onChange={(diffStyle) => {
            const theme = { ...state.theme, diffStyle };
            dispatch({ type: 'SET_THEME', theme: { diffStyle } });
            applyTheme(theme);
          }}
        />
      </Card>

      <HardwareAccelerationSetting />

      <SectionHeader title="Compaction" />
      <Card className="mb-8">
        <SettingRow
          label="Compaction model"
          description="Model that summarizes a conversation when it is compacted."
        >
          <CompactionModelPicker
            selected={selected}
            models={state.models}
            onSelect={setCompaction}
          />
        </SettingRow>
        <SettingRow
          label="Token limit"
          description="Compact once a conversation passes this size. Factory default follows the model. Limits cannot exceed the model's context window."
        >
          <TokenLimitSelect value={state.compactionTokenLimit} onSelect={setGlobalLimit} />
        </SettingRow>
      </Card>

      <SectionHeader
        title="Per-model token limits"
        description={
          <>
            Override the compaction limit for specific models. Models without an override use{' '}
            <span className="tabular-nums">{defaultLimitLabel}</span>.
          </>
        }
      />
      <Card padded>
        {overrideEntries.length === 0 && (
          <div className="px-1 py-1.5 text-body text-muted">
            No overrides — every model uses{' '}
            <span className="tabular-nums">{defaultLimitLabel}</span>.
          </div>
        )}

        <div className="space-y-2">
          {overrideEntries.map(([id, limit]) => (
            <div key={id} className="flex items-center gap-2.5 rounded-md bg-elevated px-2.5 py-2">
              <ModelIcon
                provider={providerOf(
                  state.models.find((m) => m.id === id),
                  id,
                )}
                size={16}
              />
              <span className="flex-1 truncate text-body text-primary">{modelLabel(id)}</span>
              <TokenLimitSelect
                value={limit}
                onSelect={(n) => {
                  setModelLimit(id, n);
                }}
                width="w-32"
              />
              <Button
                variant="ghost"
                size="sm"
                icon={X}
                aria-label={`Remove the ${modelLabel(id)} override`}
                title="Remove override"
                onClick={() => {
                  setModelLimit(id, undefined);
                }}
              />
            </div>
          ))}
        </div>

        {availableForOverride.length > 0 && (
          <div className="mt-2.5">
            <Dropdown
              ariaLabel="Add a model override"
              value=""
              placeholder="Add a model override…"
              triggerIcon={<Plus aria-hidden="true" className="size-icon-sm text-muted" />}
              width="w-full"
              options={availableForOverride.map((m) => ({
                value: m.id,
                label: m.displayName,
                icon: <ModelIcon provider={providerOf(m, m.id)} size={16} />,
              }))}
              onChange={(id) => {
                setModelLimit(id, state.compactionTokenLimit ?? 200_000);
              }}
            />
          </div>
        )}
      </Card>
    </div>
  );
}

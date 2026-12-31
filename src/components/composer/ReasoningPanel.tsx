import { useMemo, useRef } from 'react';
import { isReasoningEffort } from '../../lib/reasoningEffort';
import { fastModeBlockedReason, offersFastMode } from '../../lib/fastMode';
import {
  contextWindowOptions,
  offersContextWindow,
  unpinnedContextWindow,
} from '../../lib/contextWindow';
import useContextWindow from '../../hooks/useContextWindow';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import ContextWindowMenu from '../ContextWindowMenu';
import EffortSlider from '../effortSlider/EffortSlider';
import { CARD_SLIDER_STYLE, effortSliderLevels } from '../effortSlider/effortSliderCard';
import { FastModeToggle } from '../FastModeToggle';
import { ModeSwitch } from '../ModeSwitch';
import { UltracodeSwitch } from '../UltracodeSwitch';
import { offersPersistentMode } from '../../lib/persistentMode';
import { runsUltracode, ultracodeBlockedReason } from '../../lib/ultracode';
import { effortsFor } from '../ModelCatalogList';
import useModelPicker from '../useModelPicker';

const WIDTH_PX = 280;

/** The stop a chat sits on while its harness picks the effort without naming it. */
const HARNESS_DEFAULT = { value: 'default', label: 'Default' };

// The effort slider for the chat's current model, with the harness's fast mode,
// context window, Persistent and Ultracode when it offers them: how the model runs, apart from which.
export default function ReasoningPanel({ appSessionId }: { appSessionId: string | null }) {
  const {
    provider,
    providerStatuses,
    catalog,
    activeModel,
    level,
    persistentMode,
    setPersistentMode,
    ultracode,
    setUltracode,
    fastMode,
    setFastMode,
    scopedAppSessionId,
    updateReasoning,
  } = useModelPicker({ appSessionId });
  const { contextWindowTokens, providerWindow, setContextWindow } =
    useContextWindow(scopedAppSessionId);
  const panelRef = useRef<HTMLDivElement>(null);
  // A sheet on a phone sets the width; on touch focus stays on the sheet
  // rather than the slider, as every layer does (openingFocus.ts).
  const { phone, touch } = useViewportLayout();
  const efforts = useMemo(() => effortsFor(activeModel, level), [activeModel, level]);
  const isUnnamed = level === undefined && efforts.length > 0;
  const levels = useMemo(() => {
    const named = effortSliderLevels(efforts);
    return isUnnamed ? [HARNESS_DEFAULT, ...named] : named;
  }, [efforts, isUnnamed]);
  const offered = level !== undefined && efforts.includes(level) ? level : efforts.at(-1);
  const value = isUnnamed ? HARNESS_DEFAULT.value : offered;
  const showsFastMode = offersFastMode(provider);
  const showsContextWindow = offersContextWindow(provider);

  return (
    <div
      ref={panelRef}
      style={phone ? undefined : { width: WIDTH_PX }}
      className="max-w-full px-2.5 pt-1 pb-3"
    >
      {(showsFastMode || showsContextWindow) && (
        <div className="flex h-control-md items-center gap-2">
          {showsFastMode && (
            <FastModeToggle
              on={fastMode}
              blockedReason={fastModeBlockedReason(activeModel)}
              onToggle={setFastMode}
            />
          )}
          {showsContextWindow && (
            <div className="ml-auto">
              <ContextWindowMenu
                options={contextWindowOptions(
                  activeModel,
                  unpinnedContextWindow(
                    providerWindow,
                    activeModel,
                    providerStatuses.find((entry) => entry.provider === provider),
                  ),
                )}
                selected={contextWindowTokens}
                onSelect={setContextWindow}
              />
            </div>
          )}
        </div>
      )}
      {value !== undefined && (
        <EffortSlider
          levels={levels}
          value={value}
          ultracode={runsUltracode(ultracode, activeModel)}
          persistent={persistentMode}
          autoFocus={!touch}
          onCommit={(next) => {
            if (isReasoningEffort(next)) updateReasoning(next);
          }}
          style={CARD_SLIDER_STYLE}
          helpAnchor={panelRef}
        />
      )}
      {offersPersistentMode(activeModel) && (
        <div className="px-1 pt-3">
          <ModeSwitch
            label="Persistent"
            hint={
              persistentMode
                ? 'Turn it off to choose a level again. Uses your limits faster.'
                : 'Keeps working on long tasks for hours. Uses your limits faster.'
            }
            on={persistentMode}
            onChange={setPersistentMode}
          />
        </div>
      )}
      {activeModel?.supportsUltracode !== undefined && (
        <div className="px-1 pt-3">
          <UltracodeSwitch
            on={ultracode}
            blockedReason={ultracodeBlockedReason(activeModel, catalog)}
            onChange={setUltracode}
          />
        </div>
      )}
    </div>
  );
}

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { OnboardingController } from '../../hooks/useOnboarding';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { listEditors } from '../../lib/desktop';
import {
  getDefaultEditor,
  normalizeEditorId,
  setDefaultEditor,
  type EditorId,
} from '../../lib/editorOpen';
import type { OnboardingState } from '../../lib/onboarding';
import { toast } from '../../lib/toast';
import type { ProviderKind } from '@droidex/protocol';
import { RemoteFacts } from '../../features/remote/RemoteFacts';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { AgentsStep } from './AgentsStep';
import {
  AGENTS,
  canStartChats,
  chosenAgents,
  needsSetup,
  startingAgent,
  type AgentPicks,
  type FlowStep,
} from './agents';
import { DefaultsStep, type Defaults } from './DefaultsStep';
import { SetupScene } from './SetupScene';
import { StepHeader } from './StepHeader';
import { recheckAgents, useAgentSetup } from './useAgentSetup';
import { Welcome } from './Welcome';

// .ob-stage hides below 960px (onboarding.css); the films don't mount there.
// Lazily created: matchMedia does not exist in every test environment.
let stageQueryList: MediaQueryList | undefined;
const stageQuery = () => (stageQueryList ??= window.matchMedia('(min-width: 960px)'));
const subscribeStage = (onChange: () => void) => {
  const media = stageQuery();
  media.addEventListener('change', onChange);
  return () => {
    media.removeEventListener('change', onChange);
  };
};
import './onboarding.css';

const ORDER: readonly FlowStep[] = ['welcome', 'agents', 'defaults', 'remote'];

function initialDefaults(onboarding: OnboardingState | null, draftAgent: ProviderKind): Defaults {
  return {
    editor:
      onboarding?.defaultEditor === undefined
        ? getDefaultEditor()
        : normalizeEditorId(onboarding.defaultEditor),
    draftAgent,
    cliAutoUpdate: onboarding?.cliAutoUpdate ?? true,
    harnessCliAutoUpdate: onboarding?.harnessCliAutoUpdate ?? true,
    appAutoUpdate: onboarding?.appAutoUpdate ?? true,
  };
}

// Return presses the one primary action on screen and Escape goes back a
// step, unless focus is on a control that owns the key.
function useStepKeys(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const owner = event.target instanceof Element ? event.target : null;
      let selector: string;
      if (event.key === 'Enter') {
        if (owner?.closest('input, textarea, button, a, [role="menu"]')) return;
        selector = '[data-primary]';
      } else if (event.key === 'Escape') {
        if (owner?.closest('input, textarea, [role="menu"]')) return;
        selector = '[data-back]';
      } else {
        return;
      }
      const candidates = Array.from(
        root.current?.querySelectorAll<HTMLButtonElement>(selector) ?? [],
      );
      const target = candidates.find((button) => !button.disabled && !button.closest('[inert]'));
      if (!target) return;
      event.preventDefault();
      target.click();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [root]);
}

// The first-run flow: pick agents and get them ready on one screen, set a few
// defaults, then see what Remote is for. Nothing is saved until it finishes or is put off.
export default function OnboardingWizard({
  controller,
  onComplete,
}: {
  controller: OnboardingController;
  onComplete: () => void;
}) {
  const { statuses, runs, install, clearRun } = useAgentSetup(controller);
  const stageShown = useSyncExternalStore(subscribeStage, () => stageQuery().matches);
  const draftProvider = useStoreSelector((state) => state.draftProvider);
  const dispatch = useStoreDispatch();
  const root = useRef<HTMLDivElement>(null);
  const stepRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState<FlowStep>('welcome');
  const [picks, setPicks] = useState<AgentPicks>({});
  const [scanned, setScanned] = useState(false);
  const [spotlight, setSpotlight] = useState<ProviderKind>('droid');
  const [skipped, setSkipped] = useState<ProviderKind[]>([]);
  const [open, setOpen] = useState<ProviderKind | null>(null);
  const [defaults, setDefaults] = useState(() =>
    initialDefaults(controller.onboarding, draftProvider),
  );
  const [installedEditors, setInstalledEditors] = useState<EditorId[]>([]);
  const [saving, setSaving] = useState(false);
  const [seenStatuses, setSeenStatuses] = useState(statuses);

  // A row that turns ready closes itself: the sign-in or install is done.
  if (seenStatuses !== statuses) {
    const becameReady =
      open !== null && seenStatuses[open].state !== 'ready' && statuses[open].state === 'ready';
    setSeenStatuses(statuses);
    if (becameReady) setOpen(null);
  }

  const chosen = useMemo(() => chosenAgents(picks, statuses), [picks, statuses]);
  // Derived, not stored: the preferred agent may not be able to start chats
  // yet, and an agent that turns ready later has to be able to take over.
  const draftAgent = startingAgent(chosen, statuses, defaults.draftAgent);
  const installing = AGENTS.find((agent) => runs[agent]?.outcome === 'running') ?? null;

  useEffect(() => {
    let cancelled = false;
    void listEditors().then((ids) => {
      if (cancelled) return;
      setInstalledEditors(ids);
      const first = ids.at(0);
      setDefaults((current) =>
        first === undefined || ids.includes(current.editor)
          ? current
          : { ...current, editor: first },
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useStepKeys(root);

  // A step takes the focus when nothing in setup holds it, on arrival or when
  // the last step left with it: Return then presses the step's primary action
  // and Tab starts at its first control.
  const focusStep = useCallback(() => {
    if (root.current?.contains(document.activeElement)) return;
    stepRef.current?.focus({ preventScroll: true });
  }, []);

  const markScanned = useCallback(() => {
    setScanned(true);
  }, []);

  function go(next: FlowStep) {
    setStep(next);
    if (next === 'agents' && !scanned) recheckAgents();
  }

  function skipAgent(agent: ProviderKind) {
    setSkipped((current) => (current.includes(agent) ? current : [...current, agent]));
    setOpen((current) => (current === agent ? null : current));
  }

  async function complete(patch: Partial<OnboardingState>): Promise<boolean> {
    setSaving(true);
    try {
      await controller.patch({ ...patch, completed: true });
      return true;
    } catch {
      toast.error("Couldn't finish setup. Try again.");
      setSaving(false);
      return false;
    }
  }

  async function putOff() {
    if (await complete({})) onComplete();
  }

  async function finish(openRemote: boolean) {
    const { editor, cliAutoUpdate, harnessCliAutoUpdate, appAutoUpdate } = defaults;
    const saved = await complete({
      defaultEditor: editor,
      cliAutoUpdate,
      harnessCliAutoUpdate,
      appAutoUpdate,
    });
    if (!saved) return;
    setDefaultEditor(editor);
    if (chosen.includes(draftAgent) && canStartChats(statuses[draftAgent])) {
      dispatch({ type: 'SET_DRAFT_PROVIDER', provider: draftAgent });
    }
    if (openRemote) {
      dispatch({ type: 'OPEN_SETTINGS', request: { tab: 'Connections', start: true } });
    }
    onComplete();
  }

  const current = step === 'agents' ? (installing ?? open ?? spotlight) : draftAgent;

  let body: ReactNode;
  switch (step) {
    case 'welcome':
      body = (
        <Welcome
          finishing={saving}
          onStart={() => {
            go('agents');
          }}
          onSkip={() => void putOff()}
        />
      );
      break;
    case 'agents':
      body = (
        <AgentsStep
          chosen={chosen}
          statuses={statuses}
          scanned={scanned}
          runs={runs}
          installing={installing}
          skipped={skipped}
          open={open}
          availableChannels={controller.env?.availableChannels ?? []}
          onToggle={(agent) => {
            setPicks((current) => ({ ...current, [agent]: !chosen.includes(agent) }));
            setSpotlight(agent);
          }}
          onSpotlight={setSpotlight}
          onOpen={(agent) => {
            setOpen((current) => (current === agent ? null : agent));
            setSpotlight(agent);
          }}
          onInstall={install}
          onClearRun={clearRun}
          onSkip={skipAgent}
          saveApiKey={controller.saveApiKey}
          onScanned={markScanned}
          onRescan={() => {
            setScanned(false);
            recheckAgents();
          }}
        />
      );
      break;
    case 'defaults':
      body = (
        <DefaultsStep
          values={{ ...defaults, draftAgent }}
          chosen={chosen}
          statuses={statuses}
          installedEditors={installedEditors}
          onChange={(patch) => {
            setDefaults((current) => ({ ...current, ...patch }));
          }}
        />
      );
      break;
    case 'remote':
      body = (
        <div className="flex flex-col gap-6">
          <StepHeader
            title="Leave your desk"
            sub="Remote puts every chat on your phone while your laptop keeps working."
          />
          <RemoteFacts />
        </div>
      );
      break;
  }

  // While an expanded agent still needs something, its own action is the
  // primary one on screen.
  const openNeedsSetup = open !== null && needsSetup(statuses[open]);
  const continueIsPrimary = step !== 'agents' || !openNeedsSetup;
  const canContinue = step !== 'agents' || (scanned && chosen.length > 0 && installing === null);
  const at = ORDER.indexOf(step);

  return (
    <div ref={root} className="ob-root relative min-h-0 flex-1 overflow-hidden">
      <header
        data-electron-drag-region
        className="window-strip ob-top absolute left-0 top-0 z-10 flex items-center justify-end"
      >
        {step !== 'welcome' && (
          <Button variant="ghost" size="sm" disabled={saving} onClick={() => void putOff()}>
            Set up later
          </Button>
        )}
      </header>
      <div className="ob-column">
        <div className="ob-column-inner">
          <div className="ob-scroll min-h-0 flex-1 pt-16">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={step}
                ref={stepRef}
                tabIndex={-1}
                className={cn('shrink-0 outline-none', step === 'welcome' && 'flex-1')}
                onAnimationStart={focusStep}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0, transition: { duration: 0.2 } }}
                exit={{ opacity: 0, transition: { duration: 0.09 } }}
              >
                {step !== 'welcome' && (
                  <p className="mb-2 text-caption text-muted">
                    Step {at} of {ORDER.length - 1}
                  </p>
                )}
                {body}
              </motion.div>
            </AnimatePresence>
            {step !== 'welcome' && (
              <div className="ob-footer flex shrink-0 items-center justify-between gap-2 pb-12 pt-4">
                <Button
                  variant="ghost"
                  data-back
                  className="-ml-3"
                  onClick={() => {
                    go(ORDER[at - 1]);
                  }}
                >
                  Back
                </Button>
                {step === 'remote' ? (
                  <div className="flex items-center gap-2">
                    <Button disabled={saving} onClick={() => void finish(false)}>
                      Not now
                    </Button>
                    <Button
                      variant="primary"
                      data-primary
                      loading={saving}
                      disabled={saving}
                      onClick={() => void finish(true)}
                    >
                      Set up Remote
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant={continueIsPrimary ? 'primary' : 'secondary'}
                    data-primary={continueIsPrimary || undefined}
                    disabled={!canContinue}
                    onClick={() => {
                      go(ORDER[at + 1]);
                    }}
                  >
                    Continue
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="ob-stage">
        {stageShown && <SetupScene step={step} agents={chosen} current={current} />}
      </div>
    </div>
  );
}

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  SimulatorInput,
  SimulatorNote,
  SimulatorState,
  SimulatorSupport,
} from '@droidex/protocol';
import { Appshots, MousePointerSquareDashed, Pencil, Phone, Play, Tablet } from '@droidex/icons';
import { useEditChatDraft } from '../../features/composer-drafts/chatDraft';
import { useStoreDispatch } from '../../hooks/useStore';
import { useDocumentVisible } from '../../hooks/useDocumentVisible';
import { saveImage } from '../../lib/desktop';
import type { SimulatorApi } from '../../lib/desktopContract';
import { ipcErrorMessage } from '../../lib/ipcError';
import { openExternal } from '../../lib/onboarding';
import { setSimulatorShown, simulatorApi, useSimulatorState } from '../../lib/simulator';
import { toast } from '../../lib/toast';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Menu } from '../ui/Menu';
import { PanelHeader } from '../ui/PanelHeader';
import { Spinner } from '../ui/Spinner';
import { WorkspaceHeaderButton } from '../WorkspaceHeaderButton';
import { SimulatorMarks } from './SimulatorMarks';
import { SimulatorMenu } from './SimulatorMenu';
import { SimulatorNotices } from './SimulatorNotices';
import { SimulatorPicker } from './SimulatorPicker';
import { SimulatorScreen } from './SimulatorScreen';
import { SimulatorTouch } from './SimulatorTouch';
import { useSimulatorMarks, type MarkMode } from './useSimulatorMarks';

/** The Simulator pane: the chat's iOS simulator, live, with what can be done to it. */
export function SimulatorWorkspace({ appSessionId, cwd }: { appSessionId: string; cwd: string }) {
  const [support, setSupport] = useState<SimulatorSupport | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checks, setChecks] = useState(0);
  const state = useSimulatorState(appSessionId);

  useEffect(() => {
    let isCurrent = true;
    simulatorApi()
      ?.support()
      .then((found) => {
        if (!isCurrent) return;
        setSupport(found);
        setProblem(null);
      })
      .catch((error: unknown) => {
        if (isCurrent) setProblem(ipcErrorMessage(error));
      });
    return () => {
      isCurrent = false;
    };
  }, [checks]);

  const checkAgain = () => {
    setChecks((count) => count + 1);
  };
  if (problem !== null)
    return (
      <Centered>
        <EmptyState icon={Phone} title="Xcode did not answer" description={problem}>
          <Button onClick={checkAgain}>Try again</Button>
        </EmptyState>
      </Centered>
    );
  if (!support || !state) return <PanelHeader aria-busy="true" />;
  if (!support.ok) return <Unsupported reason={support.reason} onCheckAgain={checkAgain} />;
  return <Simulator key={appSessionId} state={state} cwd={cwd} />;
}

function Simulator({ state, cwd }: { state: SimulatorState; cwd: string }) {
  const { appSessionId, device, phase } = state;
  const paneRef = useRef<HTMLDivElement>(null);
  const isVisible = useDocumentVisible();
  const isLive = phase === 'live';
  const [markMode, setMarkMode] = useState<MarkMode>('off');
  const toggleMode = (mode: MarkMode) => {
    setMarkMode((current) => (current === mode ? 'off' : mode));
  };
  const editDraft = useEditChatDraft(appSessionId);
  const attempt = useCallback((action: (api: SimulatorApi) => Promise<unknown>) => {
    const api = simulatorApi();
    if (!api) return;
    action(api).catch((error: unknown) => {
      toast.error(ipcErrorMessage(error));
    });
  }, []);

  // A prompt takes along the picture of a simulator the user is looking at.
  const isShown = isLive && isVisible;
  useEffect(() => {
    if (!isShown) return;
    setSimulatorShown(appSessionId, true);
    return () => {
      setSimulatorShown(appSessionId, false);
    };
  }, [appSessionId, isShown]);

  const run = (scheme?: string) => {
    attempt((api) => api.run(appSessionId, { folder: cwd, ...(scheme ? { scheme } : {}) }));
  };
  const addScreenshot = () => {
    attempt(async (api) => {
      const { data, mimeType } = await api.screenshot(appSessionId);
      const path = await saveImage(`data:${mimeType};base64,${data}`);
      editDraft(paneRef.current, ({ images, nextSequence }) => ({
        images: [...images, { id: crypto.randomUUID(), path, sequence: nextSequence }],
        nextSequence: nextSequence + 1,
      }));
    });
  };
  const askToFix = (errors: string) => {
    editDraft(paneRef.current, ({ text }) => ({
      text: [text.trimEnd(), `The iOS app does not build. Fix this:\n${errors}`]
        .filter(Boolean)
        .join('\n\n'),
    }));
  };
  const press = (event: SimulatorInput) => {
    attempt((api) => api.input(appSessionId, event));
  };

  return (
    <div ref={paneRef} className="flex h-full min-h-0 min-w-0 flex-col">
      <PanelHeader
        leading={device && <SimulatorPicker state={state} />}
        className={device && 'pl-1.5'}
      >
        <RunButton state={state} onRun={run} />
        <WorkspaceHeaderButton
          label="Mark"
          icon={MousePointerSquareDashed}
          pressed={markMode === 'mark'}
          disabled={!isLive}
          onClick={() => {
            toggleMode('mark');
          }}
        />
        <WorkspaceHeaderButton
          label="Draw"
          icon={Pencil}
          pressed={markMode === 'draw'}
          disabled={!isLive}
          onClick={() => {
            toggleMode('draw');
          }}
        />
        <WorkspaceHeaderButton
          label="Add screenshot to prompt"
          icon={Appshots}
          disabled={!isLive}
          onClick={addScreenshot}
        />
        <SimulatorMenu
          disabled={!isLive}
          deviceName={device?.name}
          onPress={press}
          onAppearance={(appearance) => {
            attempt((api) => api.setAppearance(appSessionId, appearance));
          }}
          onTextSize={(size) => {
            attempt((api) => api.setTextSize(appSessionId, size));
          }}
          onShutDown={() => {
            if (device) attempt((api) => api.shutDown(device.udid));
          }}
        />
      </PanelHeader>
      <div className="relative min-h-0 flex-1 px-4 pb-4 pt-2">
        <Stage
          state={state}
          markMode={markMode}
          onMark={() => {
            setMarkMode('mark');
          }}
          onStepBack={() => {
            setMarkMode((mode) => (mode === 'draw' ? 'mark' : 'off'));
          }}
          onStart={() => {
            if (!device) return;
            attempt(async (api) => {
              // One that shows no picture while it is on needs a new start.
              if (phase === 'lost') {
                await api.shutDown(device.udid);
                // The chat may have taken another in the meantime.
                const now = await api.state(appSessionId);
                if (now.device?.udid !== device.udid) return;
              }
              await api.attach(appSessionId, device.udid);
            });
          }}
        />
        <SimulatorNotices
          state={state}
          onCancelRun={() => {
            attempt((api) => api.cancelRun(appSessionId));
          }}
          onAskToFix={askToFix}
          onRestoreInput={() => {
            attempt((api) => api.restoreInput(appSessionId));
          }}
        />
      </div>
    </div>
  );
}

function RunButton({
  state: { run, device },
  onRun,
}: {
  state: SimulatorState;
  onRun: (scheme?: string) => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  // An agent whose run needs a choice makes it itself, so the menu is only for the user's own.
  const [wantsRun, setWantsRun] = useState(false);
  const schemes = run?.state === 'choose' ? run.schemes : null;
  const isSettled = run !== undefined && run.state !== 'building' && run.state !== 'choose';
  useEffect(() => {
    if (isSettled) setWantsRun(false);
  }, [isSettled]);
  return (
    <>
      <WorkspaceHeaderButton
        ref={buttonRef}
        label="Build and run the app"
        icon={Play}
        disabled={!device}
        loading={run?.state === 'building'}
        onClick={() => {
          setWantsRun(true);
          if (!schemes) onRun();
        }}
      />
      <Menu
        open={wantsRun && schemes !== null}
        onClose={() => {
          setWantsRun(false);
        }}
        anchorRef={buttonRef}
        label="App to run"
      >
        {schemes?.map((scheme) => (
          <Menu.Item
            key={scheme}
            onSelect={() => {
              onRun(scheme);
            }}
          >
            {scheme}
          </Menu.Item>
        ))}
      </Menu>
    </>
  );
}

/** The device, saying on its own screen why there is no picture, or a choice of one. */
function Stage({
  state,
  markMode,
  onMark,
  onStepBack,
  onStart,
}: {
  state: SimulatorState;
  markMode: MarkMode;
  onMark: () => void;
  onStepBack: () => void;
  onStart: () => void;
}) {
  const { appSessionId, device, phase } = state;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const marking = useSimulatorMarks(state, markMode, canvasRef);
  const dispatch = useStoreDispatch();
  const openSource = (filePath: string, fileLine: number) => {
    dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'files', appSessionId, filePath, fileLine });
  };
  // The user's answer is a mark of their own on the same thing, which replaces the note.
  const answer = ({ id, box, element }: SimulatorNote) => {
    onMark();
    void marking.pick({ box, element }).then((isMade) => {
      if (isMade) void simulatorApi()?.dismissNote(appSessionId, id);
    });
  };
  if (!device || phase === 'none')
    return (
      <Centered>
        <EmptyState
          icon={Phone}
          title="Run your iOS app here"
          description="Use it, or let the agent build it and show you."
        >
          <SimulatorPicker state={state} variant="secondary" />
        </EmptyState>
      </Centered>
    );
  return (
    <SimulatorScreen
      key={device.udid}
      state={state}
      udid={device.udid}
      canvasRef={canvasRef}
      onAnswer={answer}
    >
      {phase === 'live' &&
        (markMode !== 'off' && state.screen ? (
          <SimulatorMarks
            state={state}
            screen={state.screen}
            mode={markMode}
            marking={marking}
            onStepBack={onStepBack}
            onOpenSource={openSource}
          />
        ) : (
          <SimulatorTouch
            appSessionId={appSessionId}
            deviceName={device.name}
            turn={state.screen?.turn}
          />
        ))}
      {phase === 'starting' && (
        <Centered>
          <Spinner className="size-icon-md" aria-hidden="true" />
          <p role="status" className="mt-3 text-center text-body text-secondary">
            Starting {device.name}. The first time takes about a minute.
          </p>
        </Centered>
      )}
      {(phase === 'off' || phase === 'lost') && (
        <Centered>
          <EmptyState
            icon={device.family === 'ipad' ? Tablet : Phone}
            title={phase === 'off' ? `${device.name} is off` : `Lost the picture of ${device.name}`}
            description={
              phase === 'off'
                ? 'Start it to go on. DROIDEX shuts down one that it started when nobody has used it for ten minutes.'
                : 'DROIDEX tried three times to get it back. Restarting it closes its apps.'
            }
          >
            <Button onClick={onStart}>{phase === 'off' ? 'Start' : 'Restart'}</Button>
          </EmptyState>
        </Centered>
      )}
    </SimulatorScreen>
  );
}

const SETUP: Record<
  Exclude<SimulatorSupport, { ok: true }>['reason'],
  { title: string; description: string; canFix: boolean }
> = {
  mac: {
    title: 'Simulators need a newer Mac',
    description: 'They run on a Mac with Apple silicon.',
    canFix: false,
  },
  'no-xcode': {
    title: 'Simulators come with Xcode',
    description: 'Install Xcode 27 or later, then check again.',
    canFix: true,
  },
  'old-xcode': {
    title: 'This Xcode is too old',
    description: 'Update to Xcode 27 or later, then check again.',
    canFix: true,
  },
  setup: {
    title: 'Xcode is not set up yet',
    description: 'Open Xcode once so that it can finish installing, then check again.',
    canFix: true,
  },
  'no-ios': {
    title: 'No version of iOS is installed',
    description: 'In Xcode’s settings, open Components and download iOS, then check again.',
    canFix: true,
  },
};

function Unsupported({
  reason,
  onCheckAgain,
}: {
  reason: keyof typeof SETUP;
  onCheckAgain: () => void;
}) {
  const { title, description, canFix } = SETUP[reason];
  const needsDownload = reason === 'no-xcode' || reason === 'old-xcode';
  return (
    <Centered>
      <EmptyState icon={Phone} title={title} description={description}>
        {canFix && (
          <div className="flex gap-2">
            {needsDownload && (
              <Button
                variant="ghost"
                onClick={() => {
                  void openExternal('https://developer.apple.com/xcode/');
                }}
              >
                Get Xcode
              </Button>
            )}
            <Button onClick={onCheckAgain}>Check again</Button>
          </div>
        )}
      </EmptyState>
    </Centered>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex h-full flex-col items-center justify-center px-4">{children}</div>;
}

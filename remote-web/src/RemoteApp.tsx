import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react';
import { AnimatePresence } from 'framer-motion';
import { Spinner } from '@droidex/icons';
import { Button } from '../../src/components/ui/Button';
import type { RemoteBrowserControls } from '../../src/lib/desktopContract';
import type { RemoteSceneKind } from '../../src/features/remote/RemoteScene';
import { GateButton, GateLayout, GateScreen } from './GateLayout';
import { LaunchScreen } from './LaunchScreen';
import { loadLaptopRenderer } from './laptopRenderer';
import { ReconnectPill } from './ReconnectPill';
import type { ConnectionStatus, RemoteConnection } from './remoteConnection';
import { applyLaptopTheme } from './systemTheme';
import { UnlockScreen } from './UnlockScreen';

type GateStatus = Exclude<ConnectionStatus, { kind: 'connecting' }>;

const SCENE: Record<GateStatus['kind'], RemoteSceneKind> = {
  code: 'code',
  pairing: 'allow',
  ready: 'allow',
  denied: 'allow',
  removed: 'code',
  offline: 'wake',
  error: 'wake',
};

/** The laptop's DROIDEX once this browser is unlocked, and the screens that get it there. */
export function RemoteApp({
  connection,
  controls,
}: {
  connection: RemoteConnection;
  controls: RemoteBrowserControls;
}) {
  const status = useSyncExternalStore(
    (listener) => connection.onStatus(listener),
    () => connection.status,
  );
  const [Renderer, setRenderer] = useState<ComponentType | null>(null);
  const [loadError, setLoadError] = useState('');
  // A browser approved just now sees the journey finish; a trusted one goes straight in.
  const [approvedHere, setApprovedHere] = useState(false);
  if (status.kind === 'pairing' && !approvedHere) setApprovedHere(true);
  const loading = useRef(false);
  // Going to fetch a code, or to the laptop to allow it, can drop the link: the
  // screen that sent you there waits while it comes back.
  const [asked, setAsked] = useState<GateStatus | null>(null);
  const asking = status.kind === 'code' || status.kind === 'pairing';
  if (asking && asked !== status) setAsked(status);
  if (!asking && status.kind !== 'connecting' && asked) setAsked(null);
  const shown = status.kind === 'connecting' && asked ? asked : status;

  useLayoutEffect(() => {
    applyLaptopTheme(connection.handle);
  }, [connection.handle]);

  useEffect(() => {
    if (status.kind !== 'ready' || loading.current) return;
    loading.current = true;
    loadLaptopRenderer(connection).then(
      (component) => {
        setRenderer(() => component);
      },
      (reason: unknown) => {
        loading.current = false;
        setLoadError(reason instanceof Error ? reason.message : 'DROIDEX could not start.');
      },
    );
  }, [connection, status.kind]);

  const reconnecting = status.kind === 'connecting' || status.kind === 'offline';
  const appVisible = Renderer !== null && (status.kind === 'ready' || reconnecting);

  let overlay;
  if (loadError)
    overlay = (
      <GateLayout key="gate" handle={connection.handle} scene="wake">
        <GateScreen title="DROIDEX couldn’t open" line={loadError}>
          <GateButton
            variant="primary"
            onClick={() => {
              window.location.reload();
            }}
          >
            Reload
          </GateButton>
        </GateScreen>
      </GateLayout>
    );
  // Until the laptop answers, a trusted browser cannot tell whether it needs a
  // code, so it shows the launch screen instead of flashing a gate.
  else if (shown.kind === 'connecting' || (shown.kind === 'ready' && !approvedHere))
    overlay = (
      <LaunchScreen
        key="launch"
        message={shown.kind === 'ready' ? 'Opening DROIDEX…' : 'Connecting to your laptop…'}
      />
    );
  else
    overlay = (
      <GateLayout
        key="gate"
        handle={connection.handle}
        scene={SCENE[shown.kind]}
        action={shown.kind !== 'ready' && <ForgetBrowserButton controls={controls} />}
      >
        <AnimatePresence mode="wait" initial={false}>
          <StatusScreen key={shown.kind} status={shown} connection={connection} />
        </AnimatePresence>
      </GateLayout>
    );

  return (
    <>
      {Renderer && <Renderer />}
      <ReconnectPill
        status={Renderer && reconnecting ? status.kind : null}
        retry={() => {
          connection.retry();
        }}
      />
      <AnimatePresence>{!appVisible && overlay}</AnimatePresence>
    </>
  );
}

function StatusScreen({
  status,
  connection,
}: {
  status: GateStatus;
  connection: RemoteConnection;
}) {
  const retry = () => {
    connection.retry();
  };
  switch (status.kind) {
    case 'code':
      return (
        <UnlockScreen
          status={status}
          // A browser trusted before keeps its expiry; a new one has none.
          expired={(connection.device?.expiresAt ?? 0) > 0}
          authenticate={(code) => connection.authenticate(code)}
        />
      );
    case 'pairing':
      return (
        <GateScreen
          title="Allow it on your laptop"
          line="DROIDEX is asking there whether to trust this browser. Keep this page open."
        >
          <WaitingLine text="Waiting for your laptop…" />
        </GateScreen>
      );
    case 'ready':
      return (
        <GateScreen
          title="You’re connected"
          line={`This browser now runs DROIDEX from @${connection.handle}.`}
        >
          <WaitingLine text="Opening DROIDEX…" />
        </GateScreen>
      );
    case 'offline':
      return (
        <GateScreen
          title="Can’t reach your laptop"
          line="Make sure it’s awake, online and running DROIDEX with Remote on. This page reconnects by itself."
        >
          <WaitingLine text="Trying again…" />
          <GateButton variant="secondary" onClick={retry}>
            Retry now
          </GateButton>
        </GateScreen>
      );
    case 'denied':
      return (
        <GateScreen
          title="Your laptop declined this browser"
          line="If that was a mistake, ask again and choose Allow on your laptop."
        >
          <GateButton variant="primary" onClick={retry}>
            Ask again
          </GateButton>
        </GateScreen>
      );
    case 'removed':
      return (
        <GateScreen
          title="This browser was removed"
          line="Your laptop removed access for this browser. Unlock again to reconnect."
        >
          <GateButton variant="primary" onClick={retry}>
            Unlock again
          </GateButton>
        </GateScreen>
      );
    case 'error':
      return (
        <GateScreen title="Couldn’t connect" line={<span role="alert">{status.message}</span>}>
          <GateButton variant="primary" onClick={retry}>
            Try again
          </GateButton>
        </GateScreen>
      );
  }
}

// Every gate screen offers a way out, so a browser stuck before the app opens can start over.
function ForgetBrowserButton({ controls }: { controls: RemoteBrowserControls }) {
  const [forgetting, setForgetting] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="flex min-w-0 items-center gap-2">
      {error && (
        <p role="alert" className="truncate text-caption text-danger">
          {error}
        </p>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="touch-target shrink-0"
        loading={forgetting}
        disabled={forgetting}
        onClick={() => {
          setForgetting(true);
          setError('');
          controls.forget().catch((reason: unknown) => {
            setForgetting(false);
            setError(reason instanceof Error ? reason.message : 'Unable to forget this browser.');
          });
        }}
      >
        Forget this browser
      </Button>
    </div>
  );
}

function WaitingLine({ text }: { text: string }) {
  return (
    <p role="status" className="remote-gate-wait text-body text-muted">
      <Spinner className="size-icon-sm motion-safe:animate-spin-slow" aria-hidden="true" />
      {text}
    </p>
  );
}

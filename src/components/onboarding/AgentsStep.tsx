import { useEffect, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Plus, RefreshCw } from '@droidex/icons';
import { PROVIDER_LABELS } from '../../features/providers/providerIdentity';
import { HARNESSES, type InstallChannel, type ProviderKind } from '@droidex/protocol';
import { Expand } from '../transcript/primitives';
import { Button } from '../ui/Button';
import { AgentTile } from './AgentTile';
import {
  AGENTS,
  installOptionFor,
  installOptions,
  type AgentStatus,
  type AgentStatuses,
} from './agents';
import { InstallChoice, InstallLog } from './InstallPanel';
import { ReadyBody, SignIn } from './SignInPanel';
import { StepHeader } from './StepHeader';
import { recheckAgents, type InstallRun, type InstallRuns } from './useAgentSetup';

function runLine(run: InstallRun, installer: string, skippedNote: string): ReactNode {
  if (run.outcome === 'running') {
    return <span className="shimmer-text">Installing with {installer}</span>;
  }
  if (run.outcome === 'failed') return `${skippedNote}Install didn't finish`;
  return 'Installed · looking for it';
}

function AgentRow({
  agent,
  status,
  run,
  chosen,
  open,
  skipped,
  installing,
  availableChannels,
  pickedChannel,
  onToggle,
  onSpotlight,
  onOpen,
  onPick,
  onInstall,
  onClearRun,
  onSkip,
  saveApiKey,
}: {
  agent: ProviderKind;
  status: AgentStatus;
  run: InstallRun | null;
  chosen: boolean;
  open: boolean;
  skipped: boolean;
  installing: ProviderKind | null;
  availableChannels: readonly InstallChannel[];
  pickedChannel: InstallChannel | undefined;
  onToggle: () => void;
  onSpotlight: () => void;
  onOpen: () => void;
  onPick: (channel: InstallChannel) => void;
  onInstall: (channel: InstallChannel) => void;
  onClearRun: () => void;
  onSkip: () => void;
  saveApiKey: (key: string) => Promise<void>;
}) {
  const label = PROVIDER_LABELS[agent];
  const skippedNote = skipped ? 'Skipped · ' : '';
  let line: ReactNode;
  let body: ReactNode = null;
  let action: string | null = null;

  if (run && (run.outcome === 'running' || status.state === 'missing')) {
    const runOption = installOptions(agent, [run.channel]).at(0);
    line = runLine(run, runOption?.label ?? 'the installer', skippedNote);
    action = 'Install';
    body = (
      <InstallLog
        agent={agent}
        run={run}
        command={runOption?.command ?? ''}
        onRetry={onClearRun}
        onRecheck={recheckAgents}
        onSkip={onSkip}
      />
    );
  } else if (status.state === 'checking') {
    line = <span className="shimmer-text">Checking this Mac</span>;
  } else if (status.state === 'missing') {
    line = `${skippedNote}Not installed`;
    action = 'Install';
    const options = installOptions(agent, availableChannels);
    body = (
      <InstallChoice
        agent={agent}
        options={options}
        picked={installOptionFor(options, pickedChannel)}
        locked={installing !== null}
        onPick={onPick}
        onInstall={onInstall}
        onRecheck={recheckAgents}
        onSkip={onSkip}
      />
    );
  } else if (status.state === 'unavailable') {
    line = status.reason;
    action = 'Details';
    body = (
      <div className="flex flex-col gap-3">
        <p className="text-body text-secondary">{status.reason}</p>
        <div className="flex h-8 items-center">
          <Button variant="secondary" icon={RefreshCw} onClick={recheckAgents}>
            Check again
          </Button>
        </div>
      </div>
    );
  } else if (status.state === 'signin') {
    line = `${skippedNote}${status.install.version ?? 'Installed'} · needs sign-in`;
    action = 'Sign in';
    body = <SignIn agent={agent} status={status} saveApiKey={saveApiKey} onSkip={onSkip} />;
  } else {
    line = ['Ready', status.install.version, status.account].filter(Boolean).join(' · ');
    body = <ReadyBody status={status} />;
  }

  return (
    <div className="ob-panel" data-open={open || undefined}>
      <div className="ob-agent-row">
        <button
          type="button"
          className="ob-agent-main"
          onClick={onToggle}
          onPointerEnter={onSpotlight}
          onFocus={onSpotlight}
        >
          <AgentTile agent={agent} />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex items-baseline gap-1.5">
              <span className="shrink-0 text-body-strong text-primary">{label}</span>
              <span className="min-w-0 truncate text-caption text-muted">
                {HARNESSES[agent].maker}
              </span>
            </span>
            <span className="flex h-4 min-w-0 items-center text-caption text-secondary">
              <span className="truncate">{line}</span>
            </span>
          </span>
        </button>
        <span className="flex w-24 shrink-0 justify-end phone:w-auto">
          {action !== null && body !== null && (
            <Button
              variant="ghost"
              size="sm"
              aria-expanded={open}
              disabled={installing !== null && installing !== agent}
              labelClassName="flex items-center gap-1"
              onClick={onOpen}
            >
              {action}
              <ChevronDown
                className="ob-caret size-icon-sm"
                data-open={open || undefined}
                aria-hidden="true"
              />
            </Button>
          )}
        </span>
        <button
          type="button"
          role="checkbox"
          aria-checked={chosen}
          aria-label={`Use ${label}`}
          className="ob-check-button"
          onClick={onToggle}
        >
          <span className="ob-check" aria-hidden="true">
            <Check strokeWidth={2.75} className="ob-tick size-icon-sm" />
          </span>
        </button>
      </div>
      {body !== null && (
        <Expand open={open}>
          <div className="px-3.5 pb-3.5 pt-0.5">{body}</div>
        </Expand>
      )}
    </div>
  );
}

// One screen for choosing agents and getting them ready: rows are the agents
// this Mac shows evidence of; the rest wait behind Add another agent.
export function AgentsStep({
  chosen,
  statuses,
  scanned,
  runs,
  installing,
  skipped,
  open,
  availableChannels,
  onToggle,
  onSpotlight,
  onOpen,
  onInstall,
  onClearRun,
  onSkip,
  saveApiKey,
  onScanned,
  onRescan,
}: {
  chosen: readonly ProviderKind[];
  statuses: AgentStatuses;
  scanned: boolean;
  runs: InstallRuns;
  installing: ProviderKind | null;
  skipped: readonly ProviderKind[];
  open: ProviderKind | null;
  availableChannels: readonly InstallChannel[];
  onToggle: (agent: ProviderKind) => void;
  onSpotlight: (agent: ProviderKind) => void;
  onOpen: (agent: ProviderKind) => void;
  onInstall: (agent: ProviderKind, channel: InstallChannel) => void;
  onClearRun: (agent: ProviderKind) => void;
  onSkip: (agent: ProviderKind) => void;
  saveApiKey: (key: string) => Promise<void>;
  onScanned: () => void;
  onRescan: () => void;
}) {
  const [picked, setPicked] = useState<Partial<Record<ProviderKind, InstallChannel>>>({});
  const [adding, setAdding] = useState(false);

  const scanning = AGENTS.some((agent) => statuses[agent].state === 'checking');
  useEffect(() => {
    if (!scanning && !scanned) onScanned();
  }, [scanning, scanned, onScanned]);

  // Sign-ins happen in Terminal, so coming back to the window is the moment
  // to look again.
  useEffect(() => {
    const onFocus = () => {
      recheckAgents();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const detected = AGENTS.filter((agent) => statuses[agent].state !== 'missing');
  const undetected = AGENTS.filter((agent) => statuses[agent].state === 'missing');
  const ready = chosen.filter((agent) => statuses[agent].state === 'ready');

  const row = (agent: ProviderKind) => (
    <AgentRow
      key={agent}
      agent={agent}
      status={statuses[agent]}
      run={runs[agent]}
      chosen={chosen.includes(agent)}
      open={open === agent}
      skipped={skipped.includes(agent)}
      installing={installing}
      availableChannels={availableChannels}
      pickedChannel={picked[agent]}
      onToggle={() => {
        onToggle(agent);
      }}
      onSpotlight={() => {
        onSpotlight(agent);
      }}
      onOpen={() => {
        onOpen(agent);
      }}
      onPick={(channel) => {
        setPicked((current) => ({ ...current, [agent]: channel }));
      }}
      onInstall={(channel) => {
        onInstall(agent, channel);
      }}
      onClearRun={() => {
        onClearRun(agent);
      }}
      onSkip={() => {
        onSkip(agent);
      }}
      saveApiKey={saveApiKey}
    />
  );

  let note = `${String(ready.length)} of ${String(chosen.length)} ready`;
  if (scanning) note = 'Checking this Mac for agent CLIs';
  else if (chosen.length === 0) note = 'Pick at least one agent to continue.';

  return (
    <div className="flex flex-col">
      <StepHeader
        title="Your agents"
        sub="DROIDEX runs each agent on its own CLI and keeps their chats side by side. Pick the ones you want, and get them ready here."
      />
      <div className="droid-rise mt-7 flex flex-col gap-1" style={{ animationDelay: '100ms' }}>
        {detected.map(row)}
        {undetected.length > 0 && (
          <div>
            <Button
              variant="ghost"
              icon={Plus}
              aria-expanded={adding}
              className="my-1"
              onClick={() => {
                setAdding((shown) => !shown);
              }}
            >
              Add another agent
            </Button>
            <Expand open={adding}>
              <div className="flex flex-col gap-1">{undetected.map(row)}</div>
            </Expand>
          </div>
        )}
      </div>
      <div className="mt-3 flex h-7 items-center gap-3 pl-1.5">
        <span aria-live="polite" className="min-w-0 flex-1 truncate text-caption text-muted">
          {note}
        </span>
        <Button variant="ghost" size="sm" icon={RefreshCw} disabled={scanning} onClick={onRescan}>
          Check again
        </Button>
      </div>
    </div>
  );
}

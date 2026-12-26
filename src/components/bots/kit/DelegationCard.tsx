import { useId, useState } from 'react';
import type { ProviderKind } from '@droidex/protocol';
import { PROVIDER_LABELS } from '../../../features/providers/providerIdentity';
import { AUTONOMY_LABELS, AUTONOMY_LEVELS } from '../../../lib/autonomy';
import { BypassConfirmDialog } from '../../AutonomySelector';
import { Button } from '../../ui/Button';
import { RowCaret } from '../../ui/Row';
import { Select, type SelectOption } from '../../ui/Select';
import { cn } from '../../ui/cn';
import {
  BotCard,
  BotCardActions,
  BotCardHeader,
  HarnessMark,
  ROLE_LABEL,
  RowText,
  Tile,
  effortName,
} from './BotCard';
import type { AgentOption, DelegationJob, StartPolicy } from './contract';
import { StatusIcon } from './status';

const START_POLICIES = [
  { value: 'ask', label: 'Ask me first' },
  { value: 'writers', label: 'Ask before edits' },
  { value: 'always', label: 'Just start' },
] as const satisfies readonly { value: StartPolicy; label: string }[];

export type PlanState = 'open' | 'started' | 'declined';

/**
 * The bot's plan before it hands work out: one row per agent. Open a row to
 * see why, and to change its agent, model, reasoning or autonomy. Start them
 * together, leave some out, or let the bot start them itself from now on.
 */
export function DelegationCard({
  jobs,
  agents,
  policy,
  state,
  onChange,
  onPolicy,
  onStart,
  onDismiss,
}: {
  jobs: DelegationJob[];
  agents: AgentOption[];
  policy: StartPolicy;
  state: PlanState;
  onChange: (job: DelegationJob) => void;
  onPolicy: (policy: StartPolicy) => void;
  onStart: () => void;
  onDismiss: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const count = jobs.filter((job) => job.included).length;
  if (state !== 'open') {
    return (
      <BotCard label="Plan to start agents">
        <BotCardHeader
          icon={<StatusIcon status={state === 'started' ? 'done' : 'stopped'} labelled />}
          title={state === 'started' ? `Started ${agentCount(count)}` : 'Not started'}
        />
      </BotCard>
    );
  }
  return (
    <BotCard label="Plan to start agents">
      <BotCardHeader title={`Wants to start ${agentCount(jobs.length)}`} />
      <ul>
        {jobs.map((job) => (
          <DelegationRow
            key={job.id}
            job={job}
            agents={agents}
            open={openId === job.id}
            onToggle={() => {
              setOpenId(openId === job.id ? null : job.id);
            }}
            onChange={onChange}
          />
        ))}
      </ul>
      <BotCardActions>
        <Button variant="primary" disabled={count === 0} onClick={onStart}>
          {count === 0 ? 'Start' : `Start ${agentCount(count)}`}
        </Button>
        <Button variant="ghost" onClick={onDismiss}>
          Not now
        </Button>
        <Select
          label="When the bot starts agents"
          value={policy}
          options={START_POLICIES}
          onChange={onPolicy}
          className="ml-auto"
        />
      </BotCardActions>
    </BotCard>
  );
}

function agentCount(count: number): string {
  return count === 1 ? '1 agent' : `${String(count)} agents`;
}

function DelegationRow({
  job,
  agents,
  open,
  onToggle,
  onChange,
}: {
  job: DelegationJob;
  agents: AgentOption[];
  open: boolean;
  onToggle: () => void;
  onChange: (job: DelegationJob) => void;
}) {
  const detailsId = useId();
  const [confirmBypassOpen, setConfirmBypassOpen] = useState(false);
  const agent = agents.find((option) => option.provider === job.provider);
  const model = agent?.models.find((option) => option.id === job.modelId);

  // A new agent or model may not offer the old model or effort: take its first.
  const pickModel = (provider: ProviderKind, next: AgentOption['models'][number] | undefined) => {
    if (!next) return;
    const effort = next.efforts.includes(job.effort) ? job.effort : next.efforts[0];
    onChange({ ...job, provider, modelId: next.id, effort });
  };

  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={onToggle}
        className="flex w-full items-center gap-3 px-5 py-2.5 text-left transition-colors duration-quick ease-out hover:bg-elevated"
      >
        <span
          className={cn('flex min-w-0 flex-1 items-center gap-3', !job.included && 'opacity-50')}
        >
          <Tile>
            <HarnessMark provider={job.provider} />
          </Tile>
          <RowText
            title={job.title}
            detail={`${model?.name ?? PROVIDER_LABELS[job.provider]} · ${effortName(job.effort)} · ${AUTONOMY_LABELS[job.autonomy]}`}
          />
        </span>
        <span className="bot-card-aside shrink-0 text-body text-muted">
          {job.included ? ROLE_LABEL[job.role] : 'Skipped'}
        </span>
        <RowCaret open={open} />
      </button>
      <div id={detailsId} className="expand-rows" data-open={open || undefined}>
        <div className="min-h-0 overflow-hidden" inert={!open}>
          {/* Indented past the tile, so the details line up under the title. */}
          <div className="bot-card-indent flex flex-col gap-2 pb-4 pr-5 pt-1">
            <p className="pb-2 text-pretty text-prose text-secondary">{job.why}</p>
            <Setting
              label="Agent"
              value={job.provider}
              options={agents.map(({ provider }) => ({
                value: provider,
                label: PROVIDER_LABELS[provider],
                icon: <HarnessMark provider={provider} size={14} />,
              }))}
              onChange={(provider) => {
                pickModel(
                  provider,
                  agents.find((option) => option.provider === provider)?.models[0],
                );
              }}
            />
            <Setting
              label="Model"
              value={job.modelId}
              options={(agent?.models ?? []).map(({ id, name }) => ({ value: id, label: name }))}
              onChange={(id) => {
                pickModel(
                  job.provider,
                  agent?.models.find((option) => option.id === id),
                );
              }}
            />
            <Setting
              label="Reasoning"
              value={job.effort}
              options={(model?.efforts ?? []).map((effort) => ({
                value: effort,
                label: effortName(effort),
              }))}
              onChange={(effort) => {
                onChange({ ...job, effort });
              }}
            />
            <Setting
              label="Autonomy"
              value={job.autonomy}
              options={AUTONOMY_LEVELS.map((level) => ({
                value: level,
                label: AUTONOMY_LABELS[level],
              }))}
              onChange={(autonomy) => {
                if (autonomy === 'bypass' && job.autonomy !== 'bypass') {
                  setConfirmBypassOpen(true);
                  return;
                }
                onChange({ ...job, autonomy });
              }}
            />
            {confirmBypassOpen && (
              <BypassConfirmDialog
                scope="session"
                onCancel={() => {
                  setConfirmBypassOpen(false);
                }}
                onConfirm={() => {
                  setConfirmBypassOpen(false);
                  onChange({ ...job, autonomy: 'bypass' });
                }}
              />
            )}
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2.5 mt-1 self-start"
              onClick={() => {
                onChange({ ...job, included: !job.included });
              }}
            >
              {job.included ? 'Leave this one out' : 'Put it back'}
            </Button>
          </div>
        </div>
      </div>
    </li>
  );
}

function Setting<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="shrink-0 text-body text-muted">{label}</span>
      <Select
        label={label}
        value={value}
        options={options}
        onChange={onChange}
        className="w-48 min-w-0"
      />
    </div>
  );
}

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ModelInfo, ProjectLead, ProviderKind } from '@droidex/protocol';
import { shallowEqual, useStoreSelector } from '../../hooks/useStore';
import ModelPicker from '../../components/ModelPicker';
import { ModelIcon, shortModelName } from '../../components/ModelIcon';
import { Chip } from '../../components/ui/Chip';
import { Menu } from '../../components/ui/Menu';
import { Popover } from '../../components/ui/Popover';
import { Tooltip } from '../../components/ui/Tooltip';
import { listModels, refreshProviders } from '../../lib/commands';
import {
  PROVIDER_LABELS,
  PROVIDER_MARKS,
  providerModelCatalog,
} from '../providers/providerIdentity';
import { sessionModelDisplay } from '../providers/sessionModelDisplay';
import type { ProjectLeadChoice } from './projectCommands';

/** A lead as it is, or as a new Project will start it. */
type Lead = ProjectLeadChoice & Pick<Partial<ProjectLead>, 'appSessionId'>;

/**
 * The model the lead runs on: its own pick, else what its chat runs on. The
 * chip names it, the picker highlights it and the chat's lead switches say it.
 * A lead with neither has no model yet: it starts on its harness's lowest-cost
 * one, which only the sidecar ranks.
 */
export function useLeadModel(lead: Lead): ModelInfo | undefined {
  const { models, providerStatuses, session } = useStoreSelector(
    (state) => ({
      models: state.models,
      providerStatuses: state.providerStatuses,
      session: lead.appSessionId ? state.sessions[lead.appSessionId] : undefined,
    }),
    shallowEqual,
  );
  const catalog = providerModelCatalog(lead.provider, models, providerStatuses);
  const named = (id: string) =>
    catalog.find((model) => model.id === id) ?? { id, displayName: id, isCustom: false };
  if (lead.modelId) return named(lead.modelId);
  if (session?.provider !== lead.provider) return undefined;
  const { modelInfo } = sessionModelDisplay(session, { models, providerStatuses });
  return modelInfo ?? (session.modelId ? named(session.modelId) : undefined);
}

/* The lead's chip: its harness and model, opening the same picker a chat's
   model chip opens. */
export function LeadPicker({
  lead,
  onChange,
  placement,
  note,
}: {
  lead: Lead;
  onChange: (lead: ProjectLeadChoice) => void;
  placement: 'top-end' | 'bottom-start';
  /** Under the picker: what a change does, and whether it went through. */
  note?: ReactNode;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // The arrows only move this highlight: a new model restarts the lead in a
  // new chat, so it changes on Enter or a click alone.
  const [highlighted, setHighlighted] = useState<string>();
  const { models, statuses } = useStoreSelector(
    (state) => ({ models: state.models, statuses: state.providerStatuses }),
    shallowEqual,
  );
  const model = useLeadModel(lead);
  const harness = PROVIDER_LABELS[lead.provider];
  const catalog = providerModelCatalog(lead.provider, models, statuses);
  // A model the catalog no longer lists keeps its row, so the list shows what the chip names.
  const listed =
    !model || catalog.some(({ id }) => id === model.id) ? catalog : [model, ...catalog];

  // Opening the picker is explicit refresh intent, as for a chat's.
  useEffect(() => {
    if (!open) return;
    refreshProviders();
    listModels();
  }, [open]);

  return (
    <>
      <Tooltip label={`Lead: ${harness}${model ? ` · ${model.displayName}` : ''}`}>
        <Chip
          ref={anchor}
          aria-haspopup="dialog"
          aria-expanded={open}
          icon={<ModelIcon provider={PROVIDER_MARKS[lead.provider]} size={14} />}
          className="max-w-52"
          onClick={() => {
            setOpen((shown) => !shown);
          }}
        >
          <span className="truncate text-primary">
            {model ? shortModelName(model.displayName) : harness}
          </span>
        </Chip>
      </Tooltip>
      <Popover
        open={open}
        onClose={() => {
          setOpen(false);
          setHighlighted(undefined);
        }}
        anchorRef={anchor}
        label="Lead model"
        placement={placement}
      >
        <ModelPicker
          provider={lead.provider}
          statuses={statuses}
          catalog={listed}
          selectedModelId={highlighted ?? model?.id}
          onHighlightModel={setHighlighted}
          onSelectModel={(modelId) => {
            setHighlighted(undefined);
            if (modelId !== model?.id) onChange({ provider: lead.provider, modelId });
          }}
          onSelectHarness={(provider: ProviderKind) => {
            setHighlighted(undefined);
            if (provider !== lead.provider) onChange({ provider });
          }}
          footer={
            model ? (
              note
            ) : (
              <>
                <Menu.Note>
                  Until you pick a model, the lead starts on this harness’s lowest-cost one.
                </Menu.Note>
                {note}
              </>
            )
          }
        />
      </Popover>
    </>
  );
}

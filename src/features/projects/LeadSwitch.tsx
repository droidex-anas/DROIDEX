import { useContext } from 'react';
import type { ProjectLead } from '@droidex/protocol';
import { ModelIcon, shortModelName } from '../../components/ModelIcon';
import { MessageBubble } from '../../components/transcript/messageBubble';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../providers/providerIdentity';
import { useLeadModel } from './LeadPicker';

type Lead = Pick<ProjectLead, 'provider' | 'modelId' | 'appSessionId'>;

/* Where a conversation moves on to another chat, a Project's next lead's or a
   teammate's on another harness, like the day divider: centred, quiet, with
   the new harness's mark. */
export function LeadSwitch({ lead, previous }: { lead: Lead; previous: Lead | undefined }) {
  const label = useLeadLabel(lead);
  const messaging = useContext(MessageBubble) !== null;
  const same = previous?.provider === lead.provider && previous.modelId === lead.modelId;
  const text = same ? `Restarted ${label}` : `Switched to ${label}`;
  return (
    <div
      role="separator"
      aria-label={text}
      data-testid="project-lead-switch"
      className={`mx-auto flex min-w-0 max-w-transcript select-none items-center justify-center gap-2 text-caption text-muted ${messaging ? 'pb-4' : 'py-3'}`}
    >
      <ModelIcon provider={PROVIDER_MARKS[lead.provider]} size={12} />
      <span className="truncate">{text}</span>
    </div>
  );
}

function useLeadLabel(lead: Lead): string {
  const model = useLeadModel(lead);
  const harness = PROVIDER_LABELS[lead.provider];
  return model ? `${harness} · ${shortModelName(model.displayName)}` : harness;
}

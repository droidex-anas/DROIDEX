import type { Ref } from 'react';
import type { NativeSessionCandidate } from '@droidex/protocol';
import { DROID_PROFILE_LOGINS, PROVIDER_MARKS } from '../features/providers/providerIdentity';
import { nativeSourceLabel } from '../lib/nativeSessionImport';
import { formatRelativeTime } from '../lib/time';
import { workspaceName } from '../lib/workspaces';
import { ModelIcon } from './ModelIcon';
import PaletteRow, { PaletteRowDetail } from './PaletteRow';
import { Badge } from './ui/Badge';

/** A session of another app on this computer, as a palette offers it for import. */
export function ImportSessionRow({
  candidate,
  now,
  ...row
}: {
  candidate: NativeSessionCandidate;
  now: number;
  rowRef?: Ref<HTMLButtonElement>;
  selected: boolean;
  busy: boolean;
  disabled: boolean;
  onHover: () => void;
  onSelect: () => void;
}) {
  const details = [
    nativeSourceLabel(candidate.provider),
    candidate.droidProfile && DROID_PROFILE_LOGINS[candidate.droidProfile].label,
    candidate.cwd && workspaceName(candidate.cwd),
    candidate.preview,
  ];
  return (
    <PaletteRow
      {...row}
      testId="import-session-row"
      icon={<ModelIcon provider={PROVIDER_MARKS[candidate.provider]} size={14} />}
      label={candidate.title}
      trailing={
        <>
          {candidate.existingAppSessionId && <Badge>In DROIDEX</Badge>}
          <span className="shrink-0 text-caption tabular-nums text-muted">
            {formatRelativeTime(candidate.updatedAt, now)}
          </span>
        </>
      }
    >
      <PaletteRowDetail title={candidate.cwd || undefined}>
        {details.filter(Boolean).join(' · ')}
      </PaletteRowDetail>
    </PaletteRow>
  );
}

import { automationTeammateId, type AutomationTarget, type Teammate } from '@droidex/protocol';
import { useTeammates } from '../teammates/client';

/** The teammate that does an automation's runs, if one does, and what is wrong once it was removed. */
export function useDoneBy(target: AutomationTarget | undefined): {
  teammateId: string | undefined;
  teammate: Teammate | undefined;
  removed: string | null;
} {
  const teammates = useTeammates((all) => all.teammates);
  const loaded = useTeammates((all) => all.loaded);
  const teammateId = target && automationTeammateId(target);
  const teammate = teammates.find((one) => one.id === teammateId);
  return {
    teammateId,
    teammate,
    removed:
      teammateId && loaded && !teammate ? 'Its teammate was removed. Choose who does it.' : null,
  };
}

import { named } from '../../lib/lazyNamed';

// Fetched while the app rests: a card that loads late moves what is around it.
export const loadAutomationCard = named(
  () => import('../../features/automations/AutomationProposalCard'),
  'AutomationProposalCard',
);
export const loadTeammateMessage = named(
  () => import('../../features/teammates/TeammateMessage'),
  'default',
);
export const loadTeammateAnswer = named(
  () => import('../../features/teammates/TeammateMessage'),
  'TeammateAnswer',
);

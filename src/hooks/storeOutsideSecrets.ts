import type { OutsideSecretCard } from '@droidex/protocol';
import type { AppState } from './useStore';

// Cards opened by agents outside DROIDEX: a CLI in the user's terminal. They
// belong to no chat, so they wait in their own list, in arrival order, and are
// drawn in a sheet the user opens from the sidebar or a notification.
// Display only: the answers go to the desktop app, never through this store.

export type OutsideSecretsAction =
  | { type: 'OUTSIDE_SECRET_OPENED'; card: OutsideSecretCard }
  | { type: 'OUTSIDE_SECRET_CLOSED'; requestId: string }
  | { type: 'SHOW_OUTSIDE_SECRETS'; shown: boolean };

type OutsideSecretsState = Pick<AppState, 'outsideSecrets' | 'outsideSecretsShown'>;

export function reduceOutsideSecrets<S extends OutsideSecretsState>(
  state: S,
  action: OutsideSecretsAction,
): S {
  switch (action.type) {
    case 'OUTSIDE_SECRET_OPENED':
      // The sidecar shows a card again each time the agent asks about it.
      if (state.outsideSecrets.some((card) => card.requestId === action.card.requestId))
        return state;
      return { ...state, outsideSecrets: [...state.outsideSecrets, action.card] };
    case 'OUTSIDE_SECRET_CLOSED': {
      const outsideSecrets = state.outsideSecrets.filter(
        (card) => card.requestId !== action.requestId,
      );
      if (outsideSecrets.length === state.outsideSecrets.length) return state;
      return {
        ...state,
        outsideSecrets,
        outsideSecretsShown: state.outsideSecretsShown && outsideSecrets.length > 0,
      };
    }
    case 'SHOW_OUTSIDE_SECRETS':
      return {
        ...state,
        outsideSecretsShown: action.shown && state.outsideSecrets.length > 0,
      };
  }
}

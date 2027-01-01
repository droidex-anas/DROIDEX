import { createContext } from 'react';

/** How an agent's screens show where a card stands. */
export interface ScreenPlace {
  /**
   * Small while the agent works, as in any chat; large in a column beside the
   * chat; and beside in the chat itself while that column has them.
   */
  picture: 'small' | 'large' | 'beside';
  /** Opens a chat's page here. Without it, the page opens in the Browser pane of the chat on screen. */
  openPage?: (appSessionId: string) => void;
}

export const ScreenPlace = createContext<ScreenPlace>({ picture: 'small' });

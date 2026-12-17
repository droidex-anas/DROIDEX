import { createContext } from 'react';

/** A handoff a lead read, as the transcript knows it. */
export interface HandoffTarget {
  // The chat whose transcript holds the read: the Project's lead.
  appSessionId: string;
  task: string;
  // The handoff's path inside the Project folder.
  path: string;
}

/* What a surface lets a tool call's detail do beyond the transcript. A
   Project screen provides `openHandoff` to show a handoff in its side panel;
   anywhere else the detail offers no such action. */
export interface ToolActions {
  openHandoff?: (handoff: HandoffTarget) => void;
}

export const ToolActionsContext = createContext<ToolActions>({});

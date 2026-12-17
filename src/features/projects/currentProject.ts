import { createContext } from 'react';
import type { ProjectView } from '@droidex/protocol';

/** The Project a view belongs to, for what its transcript rows name. */
export const CurrentProject = createContext<ProjectView | null>(null);

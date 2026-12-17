import { createContext, type ReactNode } from 'react';

/** How a Project's chat shows the user's words a wake passed on, when it has its own way to; null keeps the bubble. */
export const ProjectUserWords = createContext<((words: string) => ReactNode) | null>(null);

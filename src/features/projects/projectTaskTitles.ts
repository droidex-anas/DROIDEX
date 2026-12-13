import { createContext } from 'react';

/** PLAN.md's task titles by id, so a lead's update about one task can name it. */
export const ProjectTaskTitles = createContext<ReadonlyMap<string, string>>(new Map());

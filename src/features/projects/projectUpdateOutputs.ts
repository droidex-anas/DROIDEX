import { createContext } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';

/** The Library outputs a lead's replies announce, by the event each reply shows on, and how to open one. */
export const ProjectUpdateOutputs = createContext<{
  byReply: ReadonlyMap<string, readonly ArtifactRecord[]>;
  open: (artifact: ArtifactRecord) => void;
} | null>(null);

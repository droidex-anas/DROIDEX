import { createContext } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';

/** The Library outputs a lead's updates announce, by the update's call id, and how to open one. */
export const ProjectUpdateOutputs = createContext<{
  byUpdate: ReadonlyMap<string, readonly ArtifactRecord[]>;
  open: (artifact: ArtifactRecord) => void;
} | null>(null);

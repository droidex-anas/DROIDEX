import { useEffect, useState } from 'react';
import type { ArtifactContentResponse, ArtifactRecord } from '@droidex/protocol';
import { openDocSession, useDocState, type DocCopy } from '../../components/documents/docSession';
import { toast } from '../../lib/toast';
import { libraryDocCopy, libraryDocKey, libraryDocSource } from './libraryDocSource';

/** Tells the user when what they asked for did not work. */
export function reportFailure(work: Promise<unknown>): void {
  work.catch((cause: unknown) => {
    toast.error(cause instanceof Error ? cause.message : 'That did not work. Try again.');
  });
}

/** The editing session of an open Library doc or sheet, which saves it by itself. */
export function useLibraryDoc(artifact: ArtifactRecord, detail: ArtifactContentResponse) {
  const { id } = artifact;
  const [session] = useState(() =>
    openDocSession(libraryDocKey(id), libraryDocSource(id), libraryDocCopy(detail)),
  );
  const doc = useDocState(session);

  // An agent, or this document open elsewhere, can save while it is on screen.
  useEffect(() => {
    const stored = session.stored();
    if (stored.stamp === String(detail.version) && stored.title === artifact.title) return;
    session.refresh().catch(() => undefined);
  }, [session, artifact.title, detail.version]);

  /** The stored copy with everything typed so far in it. */
  const savedBefore = async (doing: string): Promise<DocCopy> => {
    if (!(await session.flush())) throw new Error(`Save this before ${doing}.`);
    return session.stored();
  };

  /** What Add to chat attaches. */
  const attachment = async (): Promise<[ArtifactRecord, string]> => {
    const { title, stamp, text } = await savedBefore('adding it to a chat');
    return [{ ...artifact, title, currentVersion: Number(stamp) }, text];
  };

  return { session, doc, savedBefore, attachment };
}

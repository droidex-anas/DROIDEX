import { useCallback, useEffect, useState } from 'react';
import type { YourPcs, YourPcsAnswers, YourPcsReply } from '@droidex/protocol/wire';
import { desktopApi } from '../../lib/desktop';

export type Pc = YourPcs['pcs'][number];
export type WaitingPc = YourPcs['waiting'][number];

/** What the user can do with their linked PCs. Only DROIDEX's own window has these calls. */
export function yourPcsApi() {
  const api = desktopApi()?.yourPcs;
  if (!api) throw new Error('Linked PCs are only available in DROIDEX’s own window.');
  return api;
}

/** The linked PCs as they are now, or why they can't be read. Null until the first answer. */
export function useYourPcs() {
  const [reply, setReply] = useState<YourPcsReply<YourPcs> | null>(null);
  const load = useCallback(() => {
    void desktopApi()?.yourPcs?.state().then(setReply);
  }, []);
  useEffect(() => {
    load();
    return desktopApi()?.yourPcs?.onChanged((value) => {
      setReply({ ok: true, value });
    });
  }, [load]);
  return { reply, load };
}

/** Linking with a link from another computer. It goes on, and its end is kept, while its dialog is closed. */
export function useJoin() {
  const [error, setError] = useState('');
  const [joined, setJoined] = useState<YourPcsAnswers['join'] | null>(null);
  return {
    error,
    joined,
    join: async (link: string) => {
      setError('');
      const answer = await yourPcsApi().join({ link });
      if (answer.ok) setJoined(answer.value);
      else setError(answer.error);
    },
    /** Read, so the next link starts afresh. */
    reset: () => {
      setError('');
      setJoined(null);
    },
  };
}

interface Removal {
  pc: Pc;
  at: number;
  /** What the removal left behind, for the user to read. Null while it is under way. */
  left: YourPcsAnswers['remove'] | null;
}

/**
 * The PCs to show. One that is being removed keeps its place after it has left the list,
 * until `release`: what came of it can take seconds, and is then read there.
 */
export function usePcRows(pcs: readonly Pc[]) {
  const [removals, setRemovals] = useState<Removal[]>([]);
  const rows: { pc: Pc; removal?: Removal | undefined }[] = pcs.map((pc) => ({
    pc,
    removal: removals.find((each) => each.pc.id === pc.id),
  }));
  for (const removal of removals)
    if (!pcs.some(({ id }) => id === removal.pc.id))
      rows.splice(removal.at, 0, { pc: removal.pc, removal });
  return {
    rows,
    hold: (pc: Pc) => {
      const at = rows.findIndex((row) => row.pc.id === pc.id);
      setRemovals((current) => [...current, { pc, at, left: null }].sort((a, b) => a.at - b.at));
    },
    tell: (pc: Pc, left: YourPcsAnswers['remove']) => {
      setRemovals((current) =>
        current.map((each) => (each.pc.id === pc.id ? { ...each, left } : each)),
      );
    },
    release: (pc: Pc) => {
      setRemovals((current) => current.filter((each) => each.pc.id !== pc.id));
    },
  };
}

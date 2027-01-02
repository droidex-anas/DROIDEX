import { useCallback, useEffect, useState } from 'react';
import type { YourPcs, YourPcsReply } from '@droidex/protocol/wire';
import { desktopApi } from '../../lib/desktop';

export type Pc = YourPcs['pcs'][number];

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
    void yourPcsApi().state().then(setReply);
  }, []);
  useEffect(() => {
    load();
    return yourPcsApi().onChanged((value) => {
      setReply({ ok: true, value });
    });
  }, [load]);
  return { reply, load };
}

/**
 * The PCs to show. One that is being removed keeps its place after it has left the list,
 * until `release`: what came of it can take seconds, and is then read there.
 */
export function usePcRows(pcs: readonly Pc[]) {
  const [held, setHeld] = useState<{ pc: Pc; at: number }[]>([]);
  const rows = [...pcs];
  for (const { pc, at } of held) if (!pcs.some(({ id }) => id === pc.id)) rows.splice(at, 0, pc);
  return {
    rows,
    hold: (pc: Pc) => {
      const at = rows.findIndex(({ id }) => id === pc.id);
      setHeld((current) => [...current, { pc, at }].sort((a, b) => a.at - b.at));
    },
    release: (pc: Pc) => {
      setHeld((current) => current.filter((each) => each.pc.id !== pc.id));
    },
  };
}

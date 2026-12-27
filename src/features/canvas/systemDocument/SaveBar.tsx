// The save bar (spec §6): the draft's change count with Discard and Save, or,
// when another version was saved since the draft's base, Discard mine and Save
// over it. useSaveDraft owns saving; the bar shows it. In a review of a
// proposal (§11) the bar is ProposalBar, with Discard and Accept.

import { useRef, useState } from 'react';
import { Button } from '../../../components/ui/Button';
import { Tooltip } from '../../../components/ui/Tooltip';
import { pushToast } from '../../../lib/toast';
import { canvasClient } from '../canvasClient';
import { canvasMessage, CanvasRequestError } from '../client';
import { currentDraft, discardDraft, type DocumentDraft } from './documentDraft';
import type { ProposalDecision } from './proposalReview';

const BAR_CLASS =
  'sticky bottom-4 mx-auto mb-4 flex max-w-2xl animate-fade-in items-center gap-2 rounded-lg bg-raised py-2 pl-4 pr-2 shadow-lg';

export type SaveState =
  | { status: 'idle' }
  | { status: 'saving' }
  | { status: 'conflict'; baseVersion: number; latestVersion: number };

const IDLE: SaveState = { status: 'idle' };

export function useSaveDraft(id: string, shown: DocumentDraft | null) {
  const [state, setState] = useState<SaveState>(IDLE);
  const savingRef = useRef(false);
  // A retry after a lost answer reuses the mutation ID, so it finds the version
  // already saved instead of conflicting with it.
  const attemptRef = useRef<{ draft: DocumentDraft; onto: number; mutationId: string } | null>(
    null,
  );

  /**
   * Saves the kit's draft onto the version it was based on or, after a
   * conflict, over the version saved since. The kit's change event then moves
   * a document showing the latest version to the saved one.
   */
  const save = async () => {
    const draft = currentDraft(id);
    if (!draft || savingRef.current) return;
    const baseVersion = conflicts(state, draft) ? state.latestVersion : draft.base.version;
    const attempt = attemptRef.current;
    const mutationId =
      attempt?.draft === draft && attempt.onto === baseVersion
        ? attempt.mutationId
        : crypto.randomUUID();
    attemptRef.current = { draft, onto: baseVersion, mutationId };
    savingRef.current = true;
    setState({ status: 'saving' });
    try {
      await canvasClient.designSystems.save(mutationId, id, baseVersion, {
        name: draft.name,
        cover: draft.cover,
        sections: draft.sections,
      });
      attemptRef.current = null;
      // An edit made while saving stays, as a draft on the version it began from.
      if (currentDraft(id) === draft) discardDraft(id);
      setState(IDLE);
    } catch (error) {
      if (error instanceof CanvasRequestError) attemptRef.current = null;
      const latestVersion = conflictVersion(error);
      setState(
        latestVersion === null
          ? IDLE
          : { status: 'conflict', baseVersion: draft.base.version, latestVersion },
      );
      if (latestVersion === null) pushToast(canvasMessage(error), 'error');
    } finally {
      savingRef.current = false;
    }
  };

  const discard = () => {
    discardDraft(id);
    setState(IDLE);
  };

  // A draft begun after the conflicting one ended has nothing to save over.
  const isPast = state.status === 'conflict' && !conflicts(state, shown);
  return { state: isPast ? IDLE : state, save, discard };
}

function conflicts(
  state: SaveState,
  draft: DocumentDraft | null,
): state is Extract<SaveState, { status: 'conflict' }> {
  return state.status === 'conflict' && state.baseVersion === draft?.base.version;
}

/** The newest version, when a save was refused because it is no longer the draft's base. */
function conflictVersion(error: unknown): number | null {
  if (!(error instanceof CanvasRequestError) || error.code !== 'revision_conflict') return null;
  return error.latestVersion ?? null;
}

export function SaveBar({
  count,
  state,
  onSave,
  onDiscard,
}: {
  count: number;
  state: SaveState;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const conflict = state.status === 'conflict' ? state.latestVersion : null;
  return (
    <div role="region" aria-label="Unsaved changes" className={BAR_CLASS}>
      <p role="status" className="min-w-0 flex-1 truncate text-body tabular-nums text-primary">
        {conflict === null
          ? `${String(count)} unsaved ${count === 1 ? 'change' : 'changes'}`
          : `Version ${String(conflict)} was saved while you edited`}
      </p>
      <Button variant="ghost" size="sm" disabled={state.status === 'saving'} onClick={onDiscard}>
        {conflict === null ? 'Discard' : 'Discard mine'}
      </Button>
      <Tooltip label="⌘S">
        <Button
          variant="primary"
          size="sm"
          loading={state.status === 'saving'}
          disabled={state.status === 'saving'}
          className={conflict === null ? undefined : 'tabular-nums'}
          aria-keyshortcuts="Meta+S"
          onClick={onSave}
        >
          {conflict === null ? 'Save' : `Save over version ${String(conflict)}`}
        </Button>
      </Tooltip>
    </div>
  );
}

/**
 * `latestVersion` is the version on screen, which the proposal replaces;
 * the proposal is stale when it was made on an earlier one.
 */
export function ProposalBar({
  latestVersion,
  isStale,
  hasDraft,
  decision,
  onAccept,
  onDiscard,
}: {
  latestVersion: number;
  isStale: boolean;
  /** Accept waits for the user's own edits to be saved or discarded. */
  hasDraft: boolean;
  decision: ProposalDecision;
  onAccept: () => void;
  onDiscard: () => void;
}) {
  const latest = `v${String(latestVersion)}`;
  let status = 'Proposal';
  if (hasDraft) status = 'Proposal · Save or discard your edits first';
  else if (isStale) status = `Proposal · ${latest} was saved since`;
  return (
    <div role="region" aria-label="Proposal" className={BAR_CLASS}>
      <p
        role="status"
        className={`min-w-0 flex-1 truncate text-body text-primary${isStale ? ' tabular-nums' : ''}`}
      >
        {status}
      </p>
      <Button
        variant="ghost"
        size="sm"
        loading={decision === 'discarding'}
        disabled={decision !== 'idle'}
        onClick={onDiscard}
      >
        Discard
      </Button>
      <Button
        variant="primary"
        size="sm"
        loading={decision === 'accepting'}
        disabled={decision !== 'idle' || hasDraft}
        className="tabular-nums"
        onClick={onAccept}
      >
        {isStale ? `Accept over ${latest}` : `Accept as v${String(latestVersion + 1)}`}
      </Button>
    </div>
  );
}

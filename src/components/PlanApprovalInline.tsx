import { useEffect, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { respondPermission, sendToSession } from '../lib/commands';
import { AUTONOMY_LABELS } from '../lib/autonomy';
import { SHORT_LABELS } from './AutonomySelector';
import { isAppUpdateInstalling, useAppUpdateInstalling } from '../lib/appUpdate';
import { isProjectWorker } from '../lib/listedChats';
import { DockedCard } from './DockedCard';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { Button } from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';

// The same three modes the composer's permission menu names, as the choice
// that starts implementation.
type PlanAutonomy = 'low' | 'medium' | 'high';
const PLAN_AUTONOMIES: PlanAutonomy[] = ['low', 'medium', 'high'];
const AUTONOMY_SEGMENTS = PLAN_AUTONOMIES.map((value) => ({
  value,
  label: `Implement with ${AUTONOMY_LABELS[value]}`,
  text: AUTONOMY_LABELS[value],
}));
// A phone's segments have room for a word each.
const SHORT_AUTONOMY_SEGMENTS = PLAN_AUTONOMIES.map((value) => ({
  value,
  label: `Implement with ${AUTONOMY_LABELS[value]}`,
  text: SHORT_LABELS[value],
}));

// Bottom approval bar shown when a spec (exit_spec_mode) is ready. The plan
// itself lives in the inline chat card / wiki reader, this only drives the
// decision (implement vs keep iterating) plus an optional steered comment.
export default function PlanApprovalInline({ appSessionId }: { appSessionId: string }) {
  const dispatch = useStoreDispatch();
  // Thumb-first on a phone: full-width actions with the primary at the bottom.
  const { phone } = useViewportLayout();
  const appUpdateInstalling = useAppUpdateInstalling();
  // Plan approvals are session-scoped: only surface the one belonging to the
  // chat given. A session waiting on more than one answers its oldest first.
  const req = useStoreSelector((current) => current.pendingPermissions[appSessionId]?.[0]);
  // A Project worker's plan runs at the autonomy its Project set, so there is
  // no level to choose.
  const isWorker = useStoreSelector((current) => isProjectWorker(current.sessions[appSessionId]));
  const [autonomy, setAutonomy] = useState<PlanAutonomy>('high');
  const [comment, setComment] = useState('');

  const requestId = req?.requestId;
  useEffect(() => {
    setComment('');
  }, [requestId]);

  if (req?.kind !== 'spec') return null;

  const text = comment.trim();

  const finish = () => {
    dispatch({
      type: 'CLEAR_PERMISSION',
      appSessionId: req.appSessionId,
      requestId: req.requestId,
    });
  };

  // Implement: approve at the chosen autonomy, then steer the comment into the turn the model is about to start.
  const implement = () => {
    if (isAppUpdateInstalling()) return;
    const outcome = `proceed_auto_run_${autonomy}` as const;
    if (!respondPermission(req.appSessionId, req.requestId, outcome)) return;
    dispatch({
      type: 'SESSION_SET_INTERACTION_MODE',
      appSessionId: req.appSessionId,
      interactionMode: 'auto',
    });
    if (text) sendToSession(req.appSessionId, text, { steerId: crypto.randomUUID() });
    finish();
  };

  // Keep iterating: reject the plan and (optionally) hand the comment back as a
  // normal message so planning continues with the feedback.
  const iterate = () => {
    if (isAppUpdateInstalling()) return;
    if (!respondPermission(req.appSessionId, req.requestId, 'cancel')) return;
    if (text) sendToSession(req.appSessionId, text);
    finish();
  };

  const openWiki = () => {
    dispatch({ type: 'SPEC_OPEN_WIKI', appSessionId: req.appSessionId });
  };

  return (
    <AnimatePresence>
      <DockedCard key={req.requestId}>
        <div className="flex items-center gap-2 px-4 pt-3.5 pb-3">
          <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
            Specification ready
          </span>
          <Button variant="ghost" size="sm" onClick={openWiki}>
            Read spec
          </Button>
        </div>

        <div className="px-4 pb-3">
          <textarea
            value={comment}
            onChange={(e) => {
              setComment(e.target.value);
            }}
            onKeyDown={(e) => {
              // During IME composition Enter confirms the composed text;
              // only trigger implement once composition has ended.
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                implement();
              }
            }}
            rows={1}
            placeholder="Add a comment (optional)…"
            className="w-full resize-none rounded-lg bg-bg/50 px-3.5 py-2.5 text-body text-primary placeholder:text-muted outline-none transition-colors focus:bg-bg/80"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 px-4 pb-3.5 phone:flex-col phone:items-stretch">
          {!isWorker && (
            <SegmentedControl
              fill={phone}
              size="md"
              label="Implementation autonomy"
              options={phone ? SHORT_AUTONOMY_SEGMENTS : AUTONOMY_SEGMENTS}
              value={autonomy}
              onChange={setAutonomy}
            />
          )}
          <div className="ml-auto flex items-center gap-2 phone:ml-0 phone:flex-col phone:items-stretch">
            <Button
              variant="ghost"
              onClick={iterate}
              disabled={appUpdateInstalling}
              title={appUpdateInstalling ? 'Installing DROIDEX update' : undefined}
            >
              Keep iterating
            </Button>
            <Button
              variant="primary"
              onClick={implement}
              disabled={appUpdateInstalling}
              title={appUpdateInstalling ? 'Installing DROIDEX update' : undefined}
            >
              {text ? 'Implement with comment' : 'Implement'}
            </Button>
          </div>
        </div>
      </DockedCard>
    </AnimatePresence>
  );
}

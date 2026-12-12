import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { respondPermission, sendToSession } from '../lib/commands';
import type { Autonomy, PermissionOutcome } from '@droidex/protocol';
import { AUTONOMY_LABELS } from '../lib/autonomy';
import { SHORT_LABELS } from './AutonomySelector';
import { isAppUpdateInstalling, useAppUpdate } from '../lib/appUpdate';
import { inlineCardMotion } from './inlineCardMotion';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { Button } from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';

// The same three modes the composer's permission menu names, as the choice
// that starts implementation.
const AUTONOMY: { value: Autonomy; outcome: PermissionOutcome }[] = [
  { value: 'low', outcome: 'proceed_auto_run_low' },
  { value: 'medium', outcome: 'proceed_auto_run_medium' },
  { value: 'high', outcome: 'proceed_auto_run_high' },
];
const AUTONOMY_SEGMENTS = AUTONOMY.map(({ value }) => ({
  value,
  label: `Implement with ${AUTONOMY_LABELS[value]}`,
  text: AUTONOMY_LABELS[value],
}));
// A phone's segments have room for a word each.
const SHORT_AUTONOMY_SEGMENTS = AUTONOMY.map(({ value }) => ({
  value,
  label: `Implement with ${AUTONOMY_LABELS[value]}`,
  text: SHORT_LABELS[value],
}));

// Bottom approval bar shown when a spec (exit_spec_mode) or mission plan
// (propose_mission) is ready. Replaces the old full-screen popover: the plan
// itself lives in the inline chat card / wiki reader, this only drives the
// decision (implement vs keep iterating) plus an optional steered comment.
export default function PlanApprovalInline({ appSessionId }: { appSessionId: string }) {
  const dispatch = useStoreDispatch();
  const reduceMotion = useReducedMotion();
  // Thumb-first on a phone: full-width actions with the primary at the bottom.
  const { phone } = useViewportLayout();
  const { downloading: appUpdateInstalling } = useAppUpdate();
  // Plan approvals are session-scoped: only surface the one belonging to the
  // chat given. A session waiting on more than one answers its oldest first.
  const req = useStoreSelector((current) => current.pendingPermissions[appSessionId]?.[0]);
  const [autonomy, setAutonomy] = useState<Autonomy>('high');
  const [comment, setComment] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const requestId = req?.requestId;
  useEffect(() => {
    setComment('');
  }, [requestId]);

  if (!req || (req.kind !== 'spec' && req.kind !== 'mission_plan')) return null;

  const isSpec = req.kind === 'spec';
  const text = comment.trim();

  const finish = () => {
    dispatch({
      type: 'CLEAR_PERMISSION',
      appSessionId: req.appSessionId,
      requestId: req.requestId,
    });
  };

  // Implement: approve at the chosen autonomy (spec) or proceed once (mission),
  // then steer the comment into the turn the model is about to start.
  const implement = () => {
    if (isAppUpdateInstalling()) return;
    const autonomyOption = AUTONOMY.find((option) => option.value === autonomy);
    if (isSpec && !autonomyOption) return;
    const outcome: PermissionOutcome = isSpec
      ? (autonomyOption?.outcome ?? 'proceed_auto_run_high')
      : 'proceed_once';
    respondPermission(req.appSessionId, req.requestId, outcome);
    if (isSpec) {
      dispatch({
        type: 'SESSION_SET_INTERACTION_MODE',
        appSessionId: req.appSessionId,
        interactionMode: 'auto',
      });
    }
    if (text) sendToSession(req.appSessionId, text, { steerId: crypto.randomUUID() });
    finish();
  };

  // Keep iterating: reject the plan and (optionally) hand the comment back as a
  // normal message so planning continues with the feedback.
  const iterate = () => {
    if (isAppUpdateInstalling()) return;
    respondPermission(req.appSessionId, req.requestId, 'cancel');
    if (text) sendToSession(req.appSessionId, text);
    finish();
  };

  const openWiki = () => {
    dispatch({ type: 'SPEC_OPEN_WIKI', appSessionId: req.appSessionId });
  };

  return (
    <AnimatePresence>
      <motion.div
        key={req.requestId}
        {...inlineCardMotion(reduceMotion)}
        className="mb-2.5 overflow-hidden rounded-xl bg-raised shadow-lg"
      >
        <div className="flex items-center gap-2 px-4 pt-3.5 pb-3">
          <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-body-strong text-primary">
            {isSpec ? 'Specification ready' : 'Mission plan proposed'}
          </span>
          <Button variant="ghost" size="sm" onClick={openWiki}>
            {isSpec ? 'Read spec' : 'Read plan'}
          </Button>
        </div>

        <div className="px-4 pb-3">
          <textarea
            ref={inputRef}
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
            placeholder={
              isSpec && !phone
                ? 'Add a comment to guide implementation (optional)…'
                : 'Add a comment (optional)…'
            }
            className="w-full resize-none rounded-lg bg-bg/50 px-3.5 py-2.5 text-body-lg text-primary placeholder:text-muted outline-none transition-colors focus:bg-bg/80"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 px-4 pb-3.5 phone:flex-col phone:items-stretch">
          {isSpec && (
            <SegmentedControl
              fill={phone}
              size="md"
              label="Implementation autonomy"
              options={phone ? SHORT_AUTONOMY_SEGMENTS : AUTONOMY_SEGMENTS}
              value={autonomy}
              onChange={setAutonomy}
            />
          )}
          <div className="flex-1 phone:hidden" />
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
      </motion.div>
    </AnimatePresence>
  );
}

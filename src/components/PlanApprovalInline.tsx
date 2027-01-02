import { useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { PermissionRequest } from '@droidex/protocol';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { respondPermission, sendToSession } from '../lib/commands';
import { isAppUpdateInstalling, useAppUpdateInstalling } from '../lib/appUpdate';
import { isProjectWorker } from '../lib/listedChats';
import { usePlanApprovalTranslation } from '../lib/locales/planApproval';
import { DockedCard } from './DockedCard';
import { useViewportLayout } from '../hooks/useViewportLayout';
import { Button } from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';

// The same three modes the composer's permission menu names, as the choice
// that starts implementation.
type PlanAutonomy = 'low' | 'medium' | 'high';
const PLAN_AUTONOMIES: PlanAutonomy[] = ['low', 'medium', 'high'];

// Bottom approval bar shown when a spec (exit_spec_mode) is ready. The plan
// itself lives in the inline chat card / wiki reader, this only drives the
// decision (implement vs keep iterating) plus an optional steered comment.
export default function PlanApprovalInline({ appSessionId }: { appSessionId: string }) {
  // Plan approvals are session-scoped: only surface the one belonging to the
  // chat given. A session waiting on more than one answers its oldest first.
  const req = useStoreSelector((current) => current.pendingPermissions[appSessionId]?.[0]);
  const [autonomyBySession, setAutonomyBySession] = useState<Partial<Record<string, PlanAutonomy>>>(
    {},
  );
  const autonomy = autonomyBySession[appSessionId] ?? 'high';
  const setAutonomy = (next: PlanAutonomy) => {
    setAutonomyBySession((current) => ({ ...current, [appSessionId]: next }));
  };

  return (
    <AnimatePresence>
      {req?.kind === 'spec' && (
        <DockedCard key={req.requestId}>
          <PlanApprovalCard req={req} autonomy={autonomy} onAutonomyChange={setAutonomy} />
        </DockedCard>
      )}
    </AnimatePresence>
  );
}

function PlanApprovalCard({
  req,
  autonomy,
  onAutonomyChange,
}: {
  req: PermissionRequest;
  autonomy: PlanAutonomy;
  onAutonomyChange: (autonomy: PlanAutonomy) => void;
}) {
  const t = usePlanApprovalTranslation();
  const dispatch = useStoreDispatch();
  // Thumb-first on a phone: full-width actions with the primary at the bottom.
  const { phone } = useViewportLayout();
  const appUpdateInstalling = useAppUpdateInstalling();
  // A Project worker's plan runs at the autonomy its Project set, so there is
  // no level to choose.
  const isWorker = useStoreSelector((current) =>
    isProjectWorker(current.sessions[req.appSessionId]),
  );
  const [comment, setComment] = useState('');

  const text = comment.trim();
  const segments = PLAN_AUTONOMIES.map((value) => {
    const level = t(`autonomy.${value}`);
    return {
      value,
      label: t('implementWith', { level }),
      // A phone's segments have room for a word each.
      text: phone ? t(`autonomyShort.${value}`) : level,
    };
  });
  const updateTitle = appUpdateInstalling ? t('installingUpdate') : undefined;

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
    <>
      <div className="flex items-center gap-2 px-4 pt-3.5 pb-3">
        <span className="min-w-0 flex-1 truncate text-body-strong text-primary">{t('ready')}</span>
        <Button variant="ghost" size="sm" onClick={openWiki}>
          {t('readSpec')}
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
          placeholder={t('commentPlaceholder')}
          className="w-full resize-none rounded-lg bg-bg/50 px-3.5 py-2.5 text-body text-primary placeholder:text-muted outline-none transition-colors focus:bg-bg/80"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2 px-4 pb-3.5 phone:flex-col phone:items-stretch">
        {!isWorker && (
          <SegmentedControl
            fill={phone}
            size="md"
            label={t('autonomyLabel')}
            options={segments}
            value={autonomy}
            onChange={onAutonomyChange}
          />
        )}
        <div className="ml-auto flex items-center gap-2 phone:ml-0 phone:flex-col phone:items-stretch">
          <Button
            variant="ghost"
            onClick={iterate}
            disabled={appUpdateInstalling}
            title={updateTitle}
          >
            {t('keepIterating')}
          </Button>
          <Button
            variant="primary"
            onClick={implement}
            disabled={appUpdateInstalling}
            title={updateTitle}
          >
            {text ? t('implementWithComment') : t('implement')}
          </Button>
        </div>
      </div>
    </>
  );
}

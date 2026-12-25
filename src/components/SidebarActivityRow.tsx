import { Fragment, type ReactNode } from 'react';
import type { PermissionOutcome, SessionQuestion } from '@droidex/protocol';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { isAppUpdateInstalling } from '../lib/appUpdate';
import { respondPermission, respondQuestion } from '../lib/commands';
import type { ActivityStatus } from '../lib/sidebarActivity';
import type { GitDiffStat } from '../types/vcs';
import { PrStateIcon } from './environment/GithubIcons';
import type { SessionRowProps } from './SidebarSessionRow';
import { Button } from './ui/Button';

// What a finished chat leaves to look at, in place of its reason: the lines
// it changed while unread, or the files still uncommitted once read, then its
// pull request.
export function ActivityRowChanges({
  status,
  changes,
  detail,
  pr,
}: {
  status: ActivityStatus;
  changes?: GitDiffStat;
  detail?: string;
  pr: SessionRowProps['pr'];
}) {
  let lead: ReactNode = detail;
  if (changes && changes.files > 0) {
    // Renames and binary edits change files without a line delta.
    const lines = status === 'review' && changes.additions + changes.deletions > 0;
    lead = lines ? (
      <span className="tabular-nums">
        <span style={{ color: 'var(--diff-add-fg)' }}>+{changes.additions}</span>{' '}
        <span style={{ color: 'var(--diff-del-fg)' }}>−{changes.deletions}</span>
      </span>
    ) : (
      `Uncommitted changes · ${String(changes.files)} file${changes.files === 1 ? '' : 's'}`
    );
  }
  return (
    <>
      {lead}
      {pr && (
        <>
          {' · '}
          <span className="inline-flex items-center gap-1 align-top tabular-nums">
            <PrStateIcon kind={pr.kind} checks={pr.checks} watching={pr.watching} size={12} />#
            {pr.number}
          </span>
        </>
      )}
    </>
  );
}

// A question the row can answer: the chat's only pending one, asking one
// thing with at most two short options, so they fit beside Reply… on one line.
function rowAnswerable(questions: SessionQuestion[] | undefined) {
  const asked = questions?.length === 1 ? questions[0].questions : [];
  const only = asked.length === 1 ? asked[0] : undefined;
  if (!only || only.multiSelect) return undefined;
  const { options } = only;
  const fits =
    options.length > 0 &&
    options.length <= 2 &&
    options.every((option) => option.label.length <= 12);
  return fits ? only : undefined;
}

// The next steps an Activity row offers under its reason. Each button sends
// what the chat's own card sends, so the chat leaves Needs you the same way.
export function ActivityRowActions({
  appSessionId,
  status,
  active,
  onOpen,
  onReply,
  onSettle,
}: {
  appSessionId: string;
  status: ActivityStatus;
  active: boolean;
  onOpen: () => void;
  onReply: () => void;
  onSettle: () => void;
}) {
  const dispatch = useStoreDispatch();
  const permission = useStoreSelector((state) => state.pendingPermissions[appSessionId]?.[0]);
  const questions = useStoreSelector((state) => state.pendingQuestions[appSessionId]);
  // A hovered row's tint comes close to the fill a secondary button rests on, so the button steps up.
  const filled = active ? undefined : 'group-hover:bg-active';

  const clearPermission = (requestId: string) => {
    dispatch({ type: 'CLEAR_PERMISSION', appSessionId, requestId });
  };
  // As PermissionInline: a refused send leaves the request up to answer again.
  const answerPermission = (outcome: PermissionOutcome) => {
    if (!permission || !respondPermission(appSessionId, permission.requestId, outcome)) return;
    clearPermission(permission.requestId);
  };
  // As PlanApprovalInline's Implement at its default autonomy, without a comment.
  const approvePlan = () => {
    if (!permission || isAppUpdateInstalling()) return;
    const spec = permission.kind === 'spec';
    const outcome = spec ? 'proceed_auto_run_high' : 'proceed_once';
    if (!respondPermission(appSessionId, permission.requestId, outcome)) return;
    if (spec) {
      dispatch({ type: 'SESSION_SET_INTERACTION_MODE', appSessionId, interactionMode: 'auto' });
    }
    clearPermission(permission.requestId);
  };
  const answerable = rowAnswerable(questions);
  // As AskUserInline when the user picks one option and submits.
  const answer = (label: string) => {
    const request = questions?.[0];
    if (!request || !answerable) return;
    const answers = [{ index: answerable.index, question: answerable.question, selected: [label] }];
    if (!respondQuestion(appSessionId, request.requestId, false, answers)) return;
    dispatch({ type: 'CLEAR_QUESTION', appSessionId, requestId: request.requestId });
  };

  const open = (
    <Button size="sm" className={filled} onClick={onOpen}>
      Open
    </Button>
  );
  switch (status) {
    // Only a command reads whole from its line (and its tooltip); an edit's
    // diff is read in the chat. Keyed by request, so a button never answers
    // a request that replaced the one shown.
    case 'approval':
      if (permission?.kind !== 'exec') return open;
      return (
        <Fragment key={permission.requestId}>
          <Button
            size="sm"
            className={filled}
            onClick={() => {
              answerPermission('proceed_once');
            }}
          >
            Allow once
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              answerPermission('refuse');
            }}
          >
            Deny
          </Button>
        </Fragment>
      );
    case 'plan':
      // A mission waiting by phase alone is approved in Mission Control.
      if (permission?.kind !== 'spec' && permission?.kind !== 'mission_plan') return open;
      return (
        <Fragment key={permission.requestId}>
          <Button size="sm" className={filled} onClick={approvePlan}>
            Approve plan
          </Button>
          <Button size="sm" variant="ghost" onClick={onOpen}>
            Open
          </Button>
        </Fragment>
      );
    // A secret to paste, and any other answer, is given on the chat's own card.
    case 'input':
      if (!questions?.length) return open;
      if (!answerable) {
        return (
          <Button size="sm" className={filled} onClick={onOpen}>
            Reply…
          </Button>
        );
      }
      return (
        <Fragment key={questions[0].requestId}>
          {answerable.options.map((option) => (
            <Button
              key={option.label}
              size="sm"
              className={filled}
              onClick={() => {
                answer(option.label);
              }}
            >
              {option.label}
            </Button>
          ))}
          <Button size="sm" variant="ghost" onClick={onOpen}>
            Reply…
          </Button>
        </Fragment>
      );
    case 'reply':
      return (
        <Button size="sm" className={filled} onClick={onReply}>
          Reply…
        </Button>
      );
    // A failed turn has no retry in the chat to send from here.
    case 'failed':
    case 'reports':
      return open;
    case 'review':
    case 'ship':
      return (
        <>
          <Button size="sm" className={filled} onClick={onSettle}>
            Looks good
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onOpen();
              dispatch({ type: 'OPEN_REVIEW_AT', scope: 'uncommitted' });
            }}
          >
            Review changes
          </Button>
        </>
      );
    default:
      return null;
  }
}

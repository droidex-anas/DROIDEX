import type { PermissionOutcome, SessionQuestion } from '@droidex/protocol';
import { useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import { isAppUpdateInstalling } from '../lib/appUpdate';
import { respondPermission, respondQuestion } from '../lib/commands';
import type { ActivityStatus } from '../lib/sidebarActivity';
import { Button } from './ui/Button';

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
  // A hovered row takes the elevated fill a secondary button rests on, so the button steps up.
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
    case 'approval':
      if (!permission) return open;
      return (
        <>
          <Button
            size="sm"
            className={filled}
            onClick={() => {
              answerPermission('proceed_once');
            }}
          >
            Approve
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
        </>
      );
    case 'plan':
      // A mission waiting by phase alone is approved in Mission Control.
      if (permission?.kind !== 'spec' && permission?.kind !== 'mission_plan') return open;
      return (
        <>
          <Button size="sm" className={filled} onClick={approvePlan}>
            Approve plan
          </Button>
          <Button size="sm" variant="ghost" onClick={onOpen}>
            Open
          </Button>
        </>
      );
    case 'input':
      // A secret to paste is entered in the chat.
      if (!questions?.length) return open;
      if (!answerable) {
        return (
          <Button size="sm" className={filled} onClick={onReply}>
            Reply…
          </Button>
        );
      }
      return (
        <>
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
          <Button size="sm" variant="ghost" onClick={onReply}>
            Reply…
          </Button>
        </>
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
      return (
        <>
          <Button size="sm" className={filled} onClick={onSettle}>
            Looks good
          </Button>
          <Button size="sm" variant="ghost" onClick={onOpen}>
            Review changes
          </Button>
        </>
      );
    default:
      return null;
  }
}

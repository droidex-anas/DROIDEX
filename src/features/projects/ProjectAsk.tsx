import { Button } from '../../components/ui/Button';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { respondQuestion } from '../../lib/commands';
import { sessionAttention } from '../../lib/sessionAttention';
import type { SessionQuestion } from '@droidex/protocol';
import type { ThreadRow } from './threadBoard';

// A question offers this many of its choices on the row; the rest are in its chat.
const CHOICES_SHOWN = 3;

/* What a project waits on, on its row: who asks and what, in one line. A plain
   choice can be answered right here, since every choice is read in full on its
   button. An approval always opens the chat, where what it allows is shown in
   full before it is allowed. */
export function ProjectAsk({
  asking,
  name,
  onOpen,
}: {
  asking: ThreadRow;
  name: string;
  onOpen: (appSessionId: string) => void;
}) {
  const dispatch = useStoreDispatch();
  const request = useStoreSelector((state) => state.pendingQuestions[asking.appSessionId]?.[0]);
  // An approval waiting in the same chat comes first, so it is not answered around.
  const approval = useStoreSelector(
    (state) =>
      sessionAttention(
        asking.appSessionId,
        state.pendingPermissions,
        state.pendingQuestions,
        state.pendingSecrets,
      ) === 'approval',
  );
  const choice = request && !approval ? singleChoice(request) : undefined;
  const answer = (label: string) => {
    if (!request || !choice) return;
    respondQuestion(request.appSessionId, request.requestId, false, [
      { index: choice.index, question: choice.question, selected: [label] },
    ]);
    dispatch({
      type: 'CLEAR_QUESTION',
      appSessionId: request.appSessionId,
      requestId: request.requestId,
    });
  };
  return (
    <div className="mx-2 mb-2 flex items-center gap-2 rounded-lg bg-surface py-2 pl-4 pr-2">
      <p className="min-w-0 flex-1 truncate text-body text-secondary" title={asking.detail}>
        <span className="text-muted">{name} asks </span>
        {choice?.question ?? asking.detail}
      </p>
      {choice?.options.slice(0, CHOICES_SHOWN).map((option) => (
        <Button
          key={option.label}
          size="sm"
          variant="secondary"
          className="max-w-40"
          title={option.description}
          onClick={() => {
            answer(option.label);
          }}
        >
          <span className="truncate">{option.label}</span>
        </Button>
      ))}
      <Button
        size="sm"
        variant={choice ? 'ghost' : 'secondary'}
        aria-label={`${choice ? 'Reply to' : 'Review'} ${name}`}
        onClick={() => {
          onOpen(asking.appSessionId);
        }}
      >
        {choice ? 'Reply' : 'Review'}
      </Button>
    </div>
  );
}

/** The question when it is one plain pick from a list, the kind a single tap answers. */
function singleChoice(request: SessionQuestion): SessionQuestion['questions'][number] | undefined {
  if (request.questions.length !== 1) return undefined;
  const [question] = request.questions;
  return !question.multiSelect && question.options.length > 0 ? question : undefined;
}

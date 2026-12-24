import type { TranscriptEvent } from '@droidex/protocol';
import { stripAnsi } from '../../lib/tools';
import { Check } from '@droidex/icons';
import { Tooltip } from '../ui/Tooltip';
import { InterruptedTag } from './primitives';
import { FailedRow, RowLine, RowObject, RowVerb } from './row';

interface AnsweredQuestion {
  question: string;
  answer: string;
}

// Droid's questionnaire numbers each `[question]` line; Claude sends a list.
function askedCount(args: unknown): number {
  if (!args || typeof args !== 'object') return 0;
  const { questionnaire, questions } = args as { questionnaire?: unknown; questions?: unknown };
  if (Array.isArray(questions)) return questions.length;
  if (typeof questionnaire !== 'string') return 0;
  return questionnaire.match(/^\s*\d+\.\s*\[question\]/gm)?.length ?? 0;
}

// Droid answers in blocks ("1. [question] …" then "[answer] …"); Claude in one
// line (`User has answered your questions: "Q"="A", …`).
function answeredQuestions(output: string): AnsweredQuestion[] {
  const blocks = output.split(/^\s*\d+\.\s*\[question\]\s*/m).slice(1);
  if (blocks.length > 0) {
    return blocks.map((block) => {
      const [question, ...rest] = block.split(/\n\s*\[answer\]\s*/);
      return { question: question.trim(), answer: rest.join('\n').trim().replace(/\n+/g, ', ') };
    });
  }
  return [...output.matchAll(/"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g)].map((match) => ({
    question: match[1],
    answer: match[2],
  }));
}

// The states with no answer to show: still waiting, dismissed, cut off, or
// settled without a result.
function oneLineVerb(state: { running: boolean; dismissed: boolean }): string {
  if (state.running) return 'Asking';
  if (state.dismissed) return 'Dismissed';
  return 'Asked';
}

// What was asked, when the call lists its questions, so one nobody answered
// can still be read.
function askedText(args: unknown): string {
  const questions = (args as { questions?: unknown } | undefined)?.questions;
  if (!Array.isArray(questions)) return '';
  return questions
    .map((asked: { question?: unknown } | null) => asked?.question)
    .filter((question) => typeof question === 'string')
    .join(' · ');
}

function countLabel(count: number): string {
  if (count === 0) return '';
  return count === 1 ? '1 question' : `${String(count)} questions`;
}

// An option the model marked as its pick carries the mark in its label; the
// answer is the choice, not the advice.
function shownAnswer(answer: string): string {
  return answer.replace(/\s*\(Recommended\)$/, '');
}

/** A question once answered, in every chat: the answer, then what was asked, muted. */
function AnsweredLine({ question, answer }: AnsweredQuestion) {
  return (
    <RowLine>
      {/* The check keeps to the answer's first line: the empty character gives
          its box the height of one line of text. */}
      <span aria-hidden="true" className="flex shrink-0 items-center self-start">
        {'\u200b'}
        <Check className="size-icon-sm text-muted" />
      </span>
      {/* The question starts from no width, so the answer keeps its own up to the row's
          and only the question is cut. */}
      <span className="line-clamp-3 min-w-0 break-words text-secondary">{answer}</span>
      <Tooltip label={question} className="block min-w-0 flex-1">
        <RowObject className="block">· {question}</RowObject>
      </Tooltip>
    </RowLine>
  );
}

/* ── A question the agent asked: the composer showed the card, so the
   transcript keeps only what was decided, one quiet line per answer. A
   dismissal is one line too; a failure opens to what went wrong. ── */
export function QuestionLine({
  event,
  output,
  error = false,
  interrupted = false,
  running = false,
}: {
  event: TranscriptEvent;
  output?: string;
  error?: boolean;
  interrupted?: boolean;
  running?: boolean;
}) {
  const out = output ? stripAnsi(output).trim() : '';
  const dismissed = error && /cancelled by user|dismissed the question/i.test(out);
  const answered = error ? [] : answeredQuestions(out);
  if (answered.length > 0) {
    return (
      <div className="flex flex-col gap-1">
        {answered.map(({ question, answer }, index) => (
          <AnsweredLine
            key={`${String(index)}-${question}`}
            question={question}
            answer={shownAnswer(answer)}
          />
        ))}
      </div>
    );
  }
  const count = countLabel(askedCount(event.toolArgs));
  if (error && !dismissed) {
    return <FailedRow verb={`Couldn't ask ${count || 'a question'}`.trim()} message={out} />;
  }
  const verb = oneLineVerb({ running, dismissed });
  const asked = askedText(event.toolArgs);
  return (
    <RowLine>
      <RowVerb live={running}>{verb}</RowVerb>
      <RowObject className="tabular-nums" title={asked}>
        {asked || count}
      </RowObject>
      {interrupted && <InterruptedTag />}
    </RowLine>
  );
}

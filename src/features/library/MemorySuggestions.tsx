import { useState } from 'react';
import type { MemorySuggestion } from '@droidex/protocol';
import { Button } from '../../components/ui/Button';

const ASKS: Record<MemorySuggestion['change'], string> = {
  add: 'Remember',
  correct: 'Change',
  retire: 'Retire',
};

function whyAsked({ said }: MemorySuggestion): string {
  const { quote, chatTitle } = said[said.length - 1];
  const others = said.length - 1;
  const chats = [
    chatTitle,
    others > 0 ? `${String(others)} other chat${others > 1 ? 's' : ''}` : '',
  ]
    .filter(Boolean)
    .join(' and ');
  return `You said “${quote}”${chats ? ` in ${chats}` : ''}.`;
}

/** Changes to memory the learning pass may not make by itself, each with the user's own words. */
export function MemorySuggestions({
  suggestions,
  onAnswer,
}: {
  suggestions: readonly MemorySuggestion[];
  onAnswer: (id: string, accept: boolean) => Promise<void>;
}) {
  const [answering, setAnswering] = useState<{ id: string; accept: boolean } | null>(null);
  if (suggestions.length === 0) return null;

  const answer = (id: string, accept: boolean) => {
    setAnswering({ id, accept });
    void onAnswer(id, accept).finally(() => {
      setAnswering(null);
    });
  };

  return (
    <section className="-mx-3 space-y-1">
      <h3 className="px-3 pb-1 text-caption font-medium text-muted">Waiting for your yes</h3>
      <ul className="space-y-0.5">
        {suggestions.map((suggestion) => {
          const { id, change, text, was, workspaceLabel } = suggestion;
          const isAnswering = answering?.id === id;
          return (
            <li
              key={id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg px-3 py-2 transition-colors duration-150 hover:bg-elevated"
            >
              <span className="w-36 shrink-0 self-start text-body-strong text-primary">
                {ASKS[change]}
              </span>
              <div className="min-w-0 flex-1 basis-72">
                <p className="text-body text-pretty text-secondary">{text}</p>
                {was && (
                  <p className="mt-0.5 text-caption text-pretty text-muted">Instead of: {was}</p>
                )}
                <p className="mt-0.5 line-clamp-2 text-caption text-pretty text-muted">
                  {whyAsked(suggestion)}
                </p>
                <p className="mt-0.5 text-caption text-muted">
                  {workspaceLabel ? `Only for ${workspaceLabel}.` : 'For every chat.'}
                </p>
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`No, leave memory as it is: ${text}`}
                  loading={isAnswering && !answering.accept}
                  disabled={answering !== null}
                  onClick={() => {
                    answer(id, false);
                  }}
                >
                  No
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={`Yes, ${ASKS[change].toLowerCase()}: ${text}`}
                  loading={isAnswering && answering.accept}
                  disabled={answering !== null}
                  onClick={() => {
                    answer(id, true);
                  }}
                >
                  Yes
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

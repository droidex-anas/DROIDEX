import { ArrowUp, ListTodo, X } from '@droidex/icons';
import { Button } from '../../ui/Button';
import { BotAppMark } from '../BotAppMark';
import type { BotApp } from '../chat/types';
import { BotCard, BotCardHeader, RowText, Tile } from './BotCard';

/** Something worth doing, and the fact that makes it worth doing now. */
export interface TaskSuggestion {
  id: string;
  /** Sent as your message when you pick it, so it reads as something you would say. */
  text: string;
  reason: string;
  /** Where the bot saw it. */
  app?: BotApp;
}

/**
 * Tasks the bot found for you, each with its reason. Picking one sends it;
 * dismissing one tells the bot not to bring it up again.
 */
export function SuggestionsCard({
  suggestions,
  onPick,
  onDismiss,
}: {
  suggestions: TaskSuggestion[];
  onPick: (suggestion: TaskSuggestion) => void;
  onDismiss: (id: string) => void;
}) {
  return (
    <BotCard label="Worth doing next">
      <BotCardHeader title="Worth doing next" />
      <ul>
        {suggestions.map((suggestion) => (
          <li key={suggestion.id} className="group/row relative">
            <button
              type="button"
              onClick={() => {
                onPick(suggestion);
              }}
              className="flex w-full items-center gap-3.5 py-2.5 pl-5 pr-14 text-left transition-colors duration-quick ease-out hover:bg-elevated"
            >
              <Tile>
                {suggestion.app ? (
                  <BotAppMark app={suggestion.app} />
                ) : (
                  <ListTodo className="size-icon-md" aria-hidden="true" />
                )}
              </Tile>
              <RowText title={suggestion.text} detail={suggestion.reason} />
            </button>
            <span className="pointer-events-none absolute inset-y-0 right-5 flex items-center text-muted transition-opacity duration-quick ease-out group-focus-within/row:opacity-0 group-hover/row:opacity-0">
              <ArrowUp className="size-icon-md" aria-hidden="true" />
            </span>
            <span className="absolute inset-y-0 right-3 flex items-center opacity-0 transition-opacity duration-quick ease-out focus-within:opacity-100 group-hover/row:opacity-100">
              <Button
                variant="ghost"
                size="sm"
                icon={X}
                aria-label={`Not this: ${suggestion.text}`}
                onClick={() => {
                  onDismiss(suggestion.id);
                }}
              />
            </span>
          </li>
        ))}
      </ul>
    </BotCard>
  );
}

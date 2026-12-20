import { BubbleShell } from './BotBubble';

/** The bot writing to you: three dots rising and falling in turn, in a bubble of its own. */
export function TypingBubble({ first }: { first: boolean }) {
  return (
    <BubbleShell from="bot" first={first} last arriving>
      <span
        role="status"
        aria-label="Typing"
        className="flex h-8 w-11 items-center justify-center gap-1"
      >
        {[0, 1, 2].map((dot) => (
          <span
            key={dot}
            className="bot-typing-dot size-1.5 rounded-full bg-secondary"
            style={{ animationDelay: `${String(dot * 0.15)}s` }}
          />
        ))}
      </span>
    </BubbleShell>
  );
}

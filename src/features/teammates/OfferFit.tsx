import { useState, type CSSProperties, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Unfold } from '../../components/bots/chat/Unfold';
import { useUserChat } from '../../components/bots/chat/userChat';
import { Switch } from '../../components/Switch';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { Collapse } from '../../components/ui/Collapse';
import type { Offer } from './offer';
import { TeammateModelChip } from './TeammateModelChip';
import type { Runs } from './TeammateModelPicker';

/** How the user likes it, as the agent understood it: to switch off, to answer, or to put in their own words. */
export function OfferFit({
  offer: { teammate, habits, questions, setHabit, answer, pickAi },
  choice,
  tell,
}: {
  offer: Offer;
  /** What it runs on when that is left to DROIDEX. */
  choice: Runs | undefined;
  tell: ReactNode;
}) {
  const [first] = useState(() => new Set(habits.map(({ text }) => text)));
  const hue = `var(--bot-${teammate.look.hue})`;
  const picked = {
    '--active': `color-mix(in oklab, ${hue} 22%, var(--elevated))`,
  } as CSSProperties;
  return (
    <>
      {habits.length > 0 && (
        <p className="px-5 pb-1 pt-1.5 text-body text-muted">How you like it</p>
      )}
      <div className="px-2">
        <AnimatePresence initial={false}>
          {habits.map((habit) => (
            <Unfold key={habit.text} arriving className="relative">
              {!first.has(habit.text) && <Glow hue={hue} />}
              <HabitRow
                habit={habit}
                hue={hue}
                onChange={(on) => {
                  setHabit(habit.text, on);
                }}
              />
            </Unfold>
          ))}
        </AnimatePresence>
        {tell}
      </div>
      {questions.map((asked) => (
        <div
          key={asked.question}
          role="group"
          aria-label={asked.question}
          style={picked}
          className="px-5 pt-3"
        >
          <p className="text-pretty pb-2 text-body text-muted">{asked.question}</p>
          <div className="flex flex-wrap gap-2">
            {asked.options.map(({ label }) => (
              <Button
                key={label}
                shrinkable
                aria-pressed={label === asked.picked}
                title={label}
                className="max-w-full"
                onClick={() => {
                  answer(asked.question, label);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
      ))}
      <Collapse open={teammate.onPullRequest === true}>
        <p className="text-pretty px-5 pt-3 text-body text-muted">
          Also starts by itself on each pull request your chats open.
        </p>
      </Collapse>
      <div className="flex min-w-0 items-center gap-1 px-5 pt-3 text-body text-muted">
        <span className="shrink-0">Model</span>
        <TeammateModelChip teammate={teammate} choice={choice} onPick={pickAi} />
      </div>
    </>
  );
}

/** Behind what the agent added or reworded while the card shows. It waits to be seen, as the card may be far up. */
function Glow({ hue }: { hue: string }) {
  return (
    <motion.span
      aria-hidden="true"
      initial={{ opacity: 0.16 }}
      whileInView={{ opacity: 0 }}
      viewport={{ once: true, amount: 0.8 }}
      transition={{ delay: 0.8, duration: 1.4 }}
      style={{ backgroundColor: hue }}
      className="absolute inset-0 rounded-lg"
    />
  );
}

function HabitRow({
  habit: { text, chats, on },
  hue,
  onChange,
}: {
  habit: Offer['habits'][number];
  hue: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="relative flex items-center gap-4 rounded-lg px-3 py-2 transition-colors duration-quick ease-out hover:bg-elevated">
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'block text-pretty break-words text-prose transition-colors duration-quick ease-out',
            on ? 'text-primary' : 'text-muted',
          )}
        >
          {text}
        </span>
        {chats.length === 1 ? (
          <OneChat id={chats[0]} />
        ) : (
          <span className="block text-body text-muted">
            {chats.length === 0 ? 'You told me' : `In ${String(chats.length)} of your chats`}
          </span>
        )}
      </span>
      {/* On, it wears the teammate's own colour. */}
      <span
        style={{ '--accent': hue, '--bg': 'var(--bot-shine)' } as CSSProperties}
        className="flex shrink-0"
      >
        <Switch label={text} checked={on} onChange={onChange} />
      </span>
    </label>
  );
}

function OneChat({ id }: { id: string }) {
  const chat = useUserChat(id);
  const words = 'In one of your chats';
  if (!chat) return <span className="block text-body text-muted">{words}</span>;
  return (
    <button
      type="button"
      title={chat.title}
      onClick={chat.open}
      className="inline-link block text-body text-muted"
    >
      {words}
    </button>
  );
}

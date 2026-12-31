import { useMemo, useState } from 'react';
import {
  isRecord,
  tailoredInstructions,
  type TailoredHabit,
  type TailoredQuestion,
  type Teammate,
} from '@droidex/protocol';
import { teammateSchema } from '@droidex/protocol/wire';
import { getLocalStorage } from '../../lib/localStorage';

/** A teammate an agent offers, fitted to how the user works. */
export interface Offered {
  teammate: Teammate;
  habits: readonly TailoredHabit[];
  questions: readonly TailoredQuestion[];
}

interface Changes {
  /** The habits switched off, by their words: one that is reworded is on again. */
  off: readonly string[];
  /** The answers picked, by question. */
  answers: Readonly<Partial<Record<string, string>>>;
  /** The model picked over the one offered then. Offering another one takes its place. */
  ai?: { over: string; pick: Teammate['ai'] };
  /** The user said not now. */
  declined?: boolean;
}

const CHANGED_KEY = 'droid-teammates-offers';
const CHANGED_KEPT = 20;

const areWords = (values: readonly unknown[]) => values.every((one) => typeof one === 'string');

const isChanges = (value: unknown): value is Changes =>
  isRecord(value) &&
  Array.isArray(value.off) &&
  areWords(value.off) &&
  isRecord(value.answers) &&
  areWords(Object.values(value.answers)) &&
  (value.declined === undefined || typeof value.declined === 'boolean') &&
  (value.ai === undefined ||
    (isRecord(value.ai) &&
      typeof value.ai.over === 'string' &&
      teammateSchema.shape.ai.safeParse(value.ai.pick).success));

/** What the user set on each card, by its teammate, for as long as the card may still be open. */
const changed = readChanged();

function readChanged(): Map<string, Changes> {
  const kept: unknown = JSON.parse(getLocalStorage()?.getItem(CHANGED_KEY) ?? '{}');
  return new Map(
    Object.entries(isRecord(kept) ? kept : {}).flatMap(([id, one]) =>
      isChanges(one) ? [[id, one]] : [],
    ),
  );
}

function keep(id: string, changes: Changes): void {
  changed.delete(id);
  changed.set(id, changes);
  getLocalStorage()?.setItem(
    CHANGED_KEY,
    JSON.stringify(Object.fromEntries([...changed].slice(-CHANGED_KEPT))),
  );
}

/** An offer the way the user set it, and what is saved when they add it. */
export function useOffer({ teammate: offered, habits, questions }: Offered) {
  const [changes, setChanges] = useState<Changes>(
    () => changed.get(offered.id) ?? { off: [], answers: {} },
  );
  const change = (part: Partial<Changes>) => {
    const next = { ...changes, ...part };
    keep(offered.id, next);
    setChanges(next);
  };
  const over = JSON.stringify(offered.ai);
  const ai = changes.ai?.over === over ? changes.ai.pick : offered.ai;
  // The same one until it changes: what it would run on is asked for each new one.
  const teammate = useMemo(() => ({ ...offered, ai }), [offered, ai]);
  const isOn = ({ text }: TailoredHabit) => !changes.off.includes(text);
  const pickedOf = ({ question, options, suggested }: TailoredQuestion) =>
    options.find(({ label }) => label === changes.answers[question])?.label ?? suggested;
  const picked = questions.flatMap((question) =>
    question.options.filter(({ label }) => label === pickedOf(question)),
  );
  const { onPullRequest: offeredPr, ...base } = teammate;
  const asksPr = questions.some(({ options }) => options.some((one) => one.onPullRequest));
  const onPr: Pick<Teammate, 'onPullRequest'> = (
    asksPr ? picked.some((one) => one.onPullRequest) : offeredPr === true
  )
    ? { onPullRequest: true }
    : {};

  return {
    teammate,
    habits: habits.map((habit) => ({ ...habit, on: isOn(habit) })),
    questions: questions.map((question) => ({ ...question, picked: pickedOf(question) })),
    tailored: {
      ...base,
      ...onPr,
      instructions: tailoredInstructions(
        teammate.instructions,
        habits.filter(isOn).map(({ text }) => text),
        picked.flatMap(({ adds }) => (adds ? [adds] : [])),
      ),
    },
    setHabit: (text: string, on: boolean) => {
      const others = changes.off.filter((one) => one !== text);
      change({ off: on ? others : [...others, text] });
    },
    answer: (question: string, label: string) => {
      change({ answers: { ...changes.answers, [question]: label } });
    },
    pickAi: (pick: Teammate['ai']) => {
      change({ ai: { over, pick } });
    },
    declined: changes.declined === true,
    setDeclined: (declined: boolean) => {
      change({ declined });
    },
  };
}

export type Offer = ReturnType<typeof useOffer>;

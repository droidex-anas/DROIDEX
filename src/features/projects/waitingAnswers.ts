import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ProjectView } from '@droidex/protocol';
import { bridge } from '../../lib/bridge';
import { respondPermission } from '../../lib/commands';
import { answerProject } from './projectCommands';
import type { WaitingEntry } from './waitingEntries';

/** Where an answer to one entry stands. Kept by entry, not by its card, which
    goes while a gate's answer is delivered and comes back if it fails. */
export interface Answering {
  busy: boolean;
  error: string | null;
  /** A failure's answer reached the lead, which settles the failure. */
  sent: boolean;
  /** A worker's request was answered, and the worker has not taken it yet. */
  unconfirmed: boolean;
}

const IDLE: Answering = { busy: false, error: null, sent: false, unconfirmed: false };
export const ALLOW = 'Allow once';

/* The user's answers to what the Project waits on, kept once for the Project
   view, so its card in the lead's chat and its row in the Needs you group say
   the same thing, and an entry in flight cannot be answered twice. */
export interface WaitingAnswers {
  answering: (key: string) => Answering;
  /** Sends the answer; false when it was not sent, such as while one is in flight. */
  answer: (entry: WaitingEntry, text: string) => Promise<boolean>;
  /** Scrolls the lead's chat to the entry's card and puts focus on it. */
  reveal: (key: string) => void;
}

export const WaitingAnswersContext = createContext<WaitingAnswers | null>(null);

export function useAnswers(): WaitingAnswers {
  const answers = useContext(WaitingAnswersContext);
  if (!answers) throw new Error('useAnswers needs a WaitingAnswersContext');
  return answers;
}

/** The DOM id of an entry's card in the lead's chat. */
export function waitingCardId(key: string): string {
  return `project-waiting-${key}`;
}

export function useWaitingAnswers(project: ProjectView, reduceMotion: boolean): WaitingAnswers {
  const [states, setStates] = useState<Readonly<Partial<Record<string, Answering>>>>({});
  // Held at once, so a second click before the next render sends nothing.
  const sending = useRef(new Set<string>());
  const update = useCallback((key: string, next: Partial<Answering>) => {
    setStates((all) => ({ ...all, [key]: { ...IDLE, ...all[key], ...next } }));
  }, []);
  // An answer sent just before the connection dropped may never have reached
  // the worker; a request still waiting takes it again.
  useEffect(
    () =>
      bridge.onReconnected(() => {
        setStates((all) =>
          Object.fromEntries(
            Object.entries(all).map(([key, state]) => [key, state?.unconfirmed ? IDLE : state]),
          ),
        );
      }),
    [],
  );

  const answer = useCallback(
    async (entry: WaitingEntry, text: string): Promise<boolean> => {
      const sent = text.trim();
      if (sending.current.has(entry.key) || states[entry.key]?.busy || !sent) return false;
      if (entry.kind === 'permission') {
        const { request } = entry;
        // Busy until the worker takes the answer and the request goes.
        const delivered = respondPermission(
          request.appSessionId,
          request.requestId,
          sent === ALLOW ? 'proceed_once' : 'refuse',
        );
        update(
          entry.key,
          delivered
            ? { busy: true, error: null, unconfirmed: true }
            : { busy: false, error: "DROIDEX isn't connected. Try again once it is." },
        );
        return delivered;
      }
      update(entry.key, { busy: true, error: null });
      sending.current.add(entry.key);
      try {
        await answerProject(project.id, entry.key, sent);
        // A failure without options stays open until the lead settles it.
        const { kind, options } = entry.item;
        update(entry.key, { busy: false, sent: kind === 'failure' && options.length === 0 });
        return true;
      } catch (failure) {
        update(entry.key, {
          busy: false,
          error: failure instanceof Error ? failure.message : String(failure),
        });
        return false;
      } finally {
        sending.current.delete(entry.key);
      }
    },
    [project.id, states, update],
  );

  const reveal = useCallback(
    (key: string) => {
      const card = document.getElementById(waitingCardId(key));
      card?.focus({ preventScroll: true });
      card?.scrollIntoView({ behavior: reduceMotion ? 'instant' : 'smooth', block: 'center' });
    },
    [reduceMotion],
  );

  return useMemo(
    () => ({ answering: (key: string) => states[key] ?? IDLE, answer, reveal }),
    [states, answer, reveal],
  );
}

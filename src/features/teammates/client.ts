import { useEffect, useSyncExternalStore } from 'react';
import type { ServerEvent, SkillInfo, Teammate, TeammatesCommand } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { teammateTag } from '../../lib/appTools';
import { bridge } from '../../lib/bridge';
import { newClientRef } from '../../lib/commands';

/** What the user writes to a teammate they have no conversation with yet. */
interface FirstMessage {
  draft: string;
  /** Its words, while the conversation they open is on its way. */
  sent?: { clientRef: string; text: string };
  error?: string;
}

interface TeammatesSnapshot {
  teammates: readonly Teammate[];
  /** False until the first list arrives. */
  loaded: boolean;
  /** The last answer of each chat the sidecar told of, by appSessionId. */
  replies: Readonly<Partial<Record<string, string>>>;
  firstMessages: Readonly<Partial<Record<string, FirstMessage>>>;
}

const RESTARTED = 'DROIDEX restarted before this was done. Try again.';

let snapshot: TeammatesSnapshot = {
  teammates: [],
  loaded: false,
  replies: {},
  firstMessages: {},
};
let initialized = false;
const listeners = new Set<() => void>();
const asked = new Set<string>();
const changes = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();

/** `select` returns a part as it is held, so a change elsewhere draws nothing again. */
export function useTeammates<T>(select: (snapshot: TeammatesSnapshot) => T): T {
  initialize();
  return useSyncExternalStore(subscribe, () => select(snapshot));
}

/** Tells `listener` the tags of the teammates now and after each change, until the answer is called. */
export function watchTeammateTags(listener: (tags: SkillInfo[]) => void): () => void {
  initialize();
  let told: readonly Teammate[] | undefined;
  const tell = () => {
    if (told === snapshot.teammates) return;
    told = snapshot.teammates;
    listener(told.map(teammateTag));
  };
  tell();
  return subscribe(tell);
}

/** The teammate the page shows: the one opened last, or the first. */
export function useShownTeammate(): Teammate | undefined {
  const teammates = useTeammates((all) => all.teammates);
  const id = useStoreSelector((state) => state.activeTeammateId);
  return teammates.find((teammate) => teammate.id === id) ?? teammates.at(0);
}

/** The last answer in a chat, asked for once. */
export function useReply(appSessionId: string | undefined): string | undefined {
  useEffect(() => {
    if (!appSessionId || asked.has(appSessionId)) return;
    asked.add(appSessionId);
    bridge.send({ type: 'teammates.readReply', appSessionId });
  }, [appSessionId]);
  return useTeammates(({ replies }) => (appSessionId ? replies[appSessionId] : undefined));
}

/** Saves a new or changed teammate. Rejects with the reason when it is refused. */
export function saveTeammate(teammate: Teammate): Promise<void> {
  return change({ type: 'teammates.save', requestId: newClientRef(), teammate });
}

export function removeTeammate(id: string): Promise<void> {
  return change({ type: 'teammates.remove', requestId: newClientRef(), id });
}

export function resetTeammate(id: string): Promise<void> {
  return change({ type: 'teammates.reset', requestId: newClientRef(), id });
}

export function writeFirstMessage(teammateId: string, message: FirstMessage | undefined): void {
  publish({ firstMessages: { ...snapshot.firstMessages, [teammateId]: message } });
}

/** What was written since the first message went, for the chat's own field to take over. */
export function takeFirstMessage(teammateId: string): string {
  const draft = snapshot.firstMessages[teammateId]?.draft ?? '';
  writeFirstMessage(teammateId, undefined);
  return draft;
}

function change(command: Extract<TeammatesCommand, { requestId: string }>): Promise<void> {
  initialize();
  return new Promise((resolve, reject) => {
    changes.set(command.requestId, { resolve, reject });
    if (bridge.sendIfConnected(command)) return;
    changes.delete(command.requestId);
    reject(new Error('Reconnect to DROIDEX to change this.'));
  });
}

function initialize(): void {
  if (initialized) return;
  initialized = true;
  bridge.subscribe(handleEvent);
  // A replaced sidecar never answers what the old one was still working on.
  bridge.subscribeRuntimeReplaced(() => {
    for (const appSessionId of asked)
      if (snapshot.replies[appSessionId] === undefined)
        bridge.send({ type: 'teammates.readReply', appSessionId });
    for (const { reject } of changes.values()) reject(new Error(RESTARTED));
    changes.clear();
    for (const message of Object.values(snapshot.firstMessages))
      if (message?.sent) settleFirstMessage(message.sent.clientRef, RESTARTED);
  });
  bridge.send({ type: 'teammates.list' });
}

function handleEvent(event: ServerEvent): void {
  switch (event.type) {
    case 'teammates.items':
      publish({ teammates: event.teammates, loaded: true });
      if (event.requestId) {
        changes.get(event.requestId)?.resolve();
        changes.delete(event.requestId);
      }
      return;
    case 'teammates.reply':
      // A read that found nothing can land after the answer that came meanwhile.
      if (event.text || snapshot.replies[event.appSessionId] === undefined)
        publish({ replies: { ...snapshot.replies, [event.appSessionId]: event.text } });
      return;
    case 'connection':
      if (event.status === 'connected') bridge.send({ type: 'teammates.list' });
      return;
    case 'session.created':
      settleFirstMessage(event.clientRef, undefined);
      return;
    case 'error':
      if (event.requestId) {
        changes.get(event.requestId)?.reject(new Error(event.message));
        changes.delete(event.requestId);
      }
      if (event.clientRef) settleFirstMessage(event.clientRef, event.message);
      return;
    default:
      return;
  }
}

// What did not go comes back into the field, with the reason.
function settleFirstMessage(clientRef: string, error: string | undefined): void {
  for (const [id, message] of Object.entries(snapshot.firstMessages)) {
    if (message?.sent?.clientRef !== clientRef) continue;
    const { draft, sent } = message;
    writeFirstMessage(
      id,
      error === undefined
        ? { draft }
        : { draft: [sent.text, draft].filter(Boolean).join('\n'), error },
    );
  }
}

function publish(next: Partial<TeammatesSnapshot>): void {
  snapshot = { ...snapshot, ...next };
  listeners.forEach((listener) => {
    listener();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

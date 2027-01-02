// A chat in a copy without its window: talks to the engine as the window does.
import { writeFileSync } from 'node:fs';
import { once } from 'node:events';
import WebSocket from 'ws';
import { BRIDGE_PROTOCOL_VERSION, PROVIDER_KINDS } from '@droidex/protocol';
import type {
  ClientCommand,
  ServerEvent,
  ServerWireMessage,
  TranscriptEvent,
} from '@droidex/protocol';
import { rawText } from '../../remote/relayConnection.js';

/**
 * Returns the chat after its first turn. `file` has it after every turn, also one that
 * the result of a longer run starts.
 */
export async function chat(
  bridge: { port: number; token: string },
  words: string,
  file: string,
): Promise<string> {
  const [, harness, cwd, goal] = /^(\S+) (\S+) (.+)$/s.exec(words) ?? [];
  const provider = PROVIDER_KINDS.find((kind) => kind === harness);
  if (!provider) throw new Error('Say: chat <claude, codex or droid> <folder> <message>');
  const query = `token=${bridge.token}&bridgeProtocol=${String(BRIDGE_PROTOCOL_VERSION)}`;
  const socket = new WebSocket(`ws://127.0.0.1:${String(bridge.port)}?${query}`);
  await once(socket, 'open');
  const send = (command: ClientCommand) => {
    socket.send(JSON.stringify(command));
  };
  const clientRef = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    let id: string | undefined;
    let isBusy = false;
    const rows = new Map<string, string>();
    const add = ({
      id: rowId,
      kind,
      text = '',
      textUpdate,
      toolName,
      toolArgs,
      toolUseId,
    }: TranscriptEvent) => {
      if (kind === 'thinking') return;
      const key = textUpdate?.messageId ?? (toolUseId ? kind + toolUseId : rowId);
      if (textUpdate?.kind === 'delta') rows.set(key, (rows.get(key) ?? '') + text);
      else if (kind === 'text') rows.set(key, text);
      else
        rows.set(key, [kind, toolName, JSON.stringify(toolArgs), text].filter(Boolean).join(' '));
    };
    const isOurs = (error: { clientRef?: string; appSessionId?: string }) =>
      error.clientRef === clientRef || (id !== undefined && error.appSessionId === id);
    const receive = (event: ServerEvent) => {
      if (event.type === 'session.created' && event.clientRef === clientRef)
        id = event.session.appSessionId;
      else if (event.type === 'error' && isOurs(event)) reject(new Error(event.message));
      else if (event.type === 'session.updated' && event.session.appSessionId === id) {
        const wasBusy = isBusy;
        isBusy = event.session.streaming === true;
        if (!wasBusy || isBusy) return;
        const text = [...rows.values()].join('\n\n');
        writeFileSync(file, `${text}\n`, { mode: 0o600 });
        resolve(`${text}\n\nWhat follows goes to ${file}`);
      } else if (event.type === 'event.appended' && event.event.appSessionId === id)
        add(event.event);
    };
    socket.on('message', (raw) => {
      const message = JSON.parse(rawText(raw)) as ServerWireMessage;
      if (message.type === 'events.batch') for (const { event } of message.events) receive(event);
      else if (message.type === 'error') receive(message);
    });
    // Nobody is there to allow a tool, so it runs on high.
    send({
      type: 'session.create',
      clientRef,
      title: 'Link',
      goal,
      cwd,
      provider,
      sessionPurpose: 'chat',
      autonomy: 'high',
    });
  });
}

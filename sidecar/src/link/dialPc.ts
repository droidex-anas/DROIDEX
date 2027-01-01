import WebSocket from 'ws';
import { linkGreetingSchema, pcKeySchema } from '@droidex/protocol/wire';
import type { AddedPc, LinkHello, LinkWelcome } from '@droidex/protocol/wire';
import {
  acceptHostHello,
  isRecord,
  MAX_RELAY_FRAME_BYTES,
} from '../../../packages/remote/src/index.js';
import { rawText } from '../remote/relayConnection.js';
import { Refused } from './joinLink.js';
import { pcAddress } from './pcAddress.js';
import { PipeClosed, SealedPipe, type LinkBudget } from './sealedPipe.js';

const ANSWER_MS = 10_000;
const HEARTBEAT_MS = 10_000;

/** The other PC, or the relay on the way to it, can't be reached right now. */
export class Unreachable extends Error {}

export const noRelay = () =>
  new Unreachable('Can’t reach the relay. Check your connection and try again.');
const noAnswer = (name: string) =>
  new Unreachable(`${name} did not answer. Try again in a moment.`);

interface Dial {
  relayUrl: string;
  to: { id: string; name: string };
  budget: LinkBudget;
  /** Makes the hello, signed for this one connection. */
  hello: (proof: string) => Promise<LinkHello>;
  /** Gives up, also while the other PC's user decides. */
  signal: AbortSignal;
  /** The other PC asks its user first. */
  onWaiting?: () => void;
}

/** Opens a sealed pipe to the PC with this fingerprint and waits until it lets this one in. */
export async function dialPc(
  dial: Dial,
): Promise<{ pipe: SealedPipe; key: AddedPc['key']; welcome: LinkWelcome }> {
  const { pipe, key } = await openPipe(dial);
  // The handshake proved the other side's key, so it may send more than a greeting.
  pipe.trust();
  const giveUp = () => {
    pipe.close();
  };
  const deadline = setTimeout(giveUp, ANSWER_MS);
  dial.signal.addEventListener('abort', giveUp);
  let waiting = false;
  try {
    pipe.send(await dial.hello(pipe.helloProof));
    for (;;) {
      const greeting = linkGreetingSchema.parse(await pipe.next());
      clearTimeout(deadline);
      if (greeting.type === 'welcome') return { pipe, key, welcome: greeting };
      if (greeting.type === 'refused') throw new Refused(greeting.reason, greeting.removal);
      waiting = true;
      dial.onWaiting?.();
    }
  } catch (error) {
    pipe.close();
    throw error instanceof PipeClosed && !waiting ? noAnswer(dial.to.name) : error;
  } finally {
    clearTimeout(deadline);
    dial.signal.removeEventListener('abort', giveUp);
  }
}

function openPipe({
  relayUrl,
  to,
  budget,
}: Dial): Promise<{ pipe: SealedPipe; key: AddedPc['key'] }> {
  return new Promise((resolve, reject) => {
    const address = pcAddress(to.id);
    const url = new URL(relayUrl);
    url.pathname = `/v1/handles/${address}/socket`;
    const socket = new WebSocket(url, { maxPayload: MAX_RELAY_FRAME_BYTES });
    let pipe: SealedPipe | undefined;
    let greeted = false;
    let silent = false;
    let problem: Error = noRelay();
    const give = (error: Error) => {
      problem = error;
      socket.terminate();
    };
    const deadline = setTimeout(() => {
      give(problem);
    }, ANSWER_MS);
    // The relay answers a raw ping itself. No answer until the next one means the line is dead.
    const heartbeat = setInterval(() => {
      if (silent) {
        socket.terminate();
        return;
      }
      silent = true;
      if (socket.readyState === WebSocket.OPEN) socket.send('ping');
    }, HEARTBEAT_MS);
    heartbeat.unref();

    const send = (payload: unknown) => {
      if (socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify({ type: 'forward', payload }));
    };
    const greet = async (hostHello: unknown) => {
      greeted = true;
      const { channel, clientHello } = await acceptHostHello(address, to.id, hostHello);
      // The handshake checked that this key has the fingerprint that was dialled.
      const key = pcKeySchema.parse(isRecord(hostHello) ? hostHello.publicKey : null);
      send(clientHello);
      const close = () => {
        socket.close();
      };
      pipe = new SealedPipe(channel, { write: send, close }, budget);
      clearTimeout(deadline);
      resolve({ pipe, key });
    };

    const receive = (message: unknown) => {
      if (!isRecord(message)) return;
      if (message.type === 'relay-ready') {
        if (message.laptopOnline !== true)
          give(
            new Unreachable(
              `${to.name} is off or has no internet. Start DROIDEX there and try again.`,
            ),
          );
        else problem = noAnswer(to.name);
      } else if (message.type === 'forward') {
        if (pipe) pipe.receive(message.payload);
        else if (!greeted)
          greet(message.payload).catch(() => {
            give(
              new Error(
                `Something else answered in place of ${to.name}, so nothing was sent to it.`,
              ),
            );
          });
      }
    };

    socket.on('message', (raw) => {
      silent = false;
      const text = rawText(raw);
      if (text === 'pong') return;
      try {
        receive(JSON.parse(text));
      } catch {
        socket.terminate();
      }
    });
    socket.on('error', () => {
      socket.terminate();
    });
    socket.on('close', () => {
      clearTimeout(deadline);
      clearInterval(heartbeat);
      pipe?.lineEnded();
      reject(problem);
    });
  });
}
